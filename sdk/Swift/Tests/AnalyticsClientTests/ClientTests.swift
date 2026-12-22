import DeviceCheck
import Foundation
import Testing
import os

@testable import AnalyticsClient

private enum Demo: String, AnalyticsEvent {
    case joined, posted, shared
    static let appID = "demo"
    static let planVersion = 2
    static let planDigest = String(repeating: "a", count: 64)
    static let orderedKeys = ["joined", "posted", "shared"]
    static let participationKey = "joined"
    var eventKey: String { rawValue }
}

private enum UpdatedDemo: String, AnalyticsEvent {
    case joined, posted, shared, exported
    static let appID = Demo.appID
    static let planVersion = 3
    static let planDigest = String(repeating: "b", count: 64)
    static let orderedKeys = ["joined", "posted", "shared", "exported"]
    static let participationKey = "joined"
    var eventKey: String { rawValue }
}

private struct Memory {
    var rejectRead = false
    var rejectChoice = false
    var choice: Choice?
    var firstSave: Installation?
    var installation: Installation?
    var operations = 0
    var rejectWrites = false
}

private final class Vault: Storage {
    let memory = OSAllocatedUnfairLock(initialState: Memory())
    func choice() throws -> Choice? {
        try memory.withLock {
            if $0.rejectRead { throw CocoaError(.fileReadNoPermission) }
            return $0.choice
        }
    }
    func setChoice(_ value: Choice) throws {
        try memory.withLock {
            if $0.rejectChoice { throw CocoaError(.fileWriteNoPermission) }
            $0.choice = value
        }
    }
    func load() -> Installation? {
        memory.withLock {
            $0.operations += 1
            return $0.installation
        }
    }

    func save(_ value: Installation) throws {
        try memory.withLock {
            if $0.rejectWrites { throw CocoaError(.fileWriteNoPermission) }
            $0.operations += 1
            if $0.firstSave == nil { $0.firstSave = value }
            $0.installation = value
        }
    }
}

private let keyID = Data(repeating: 1, count: 32).base64EncodedString()
private let challenge = Response(status: 200, body: Data(#"{"challenge":"example"}"#.utf8))
private let grants = Response(
    status: 200,
    body: Data(
        """
        {"expiresAt":1829952000,"grants":[
         {"key":"shared","grant":"C"},{"key":"posted","grant":"B"},{"key":"joined","grant":"A"}]}
        """.utf8))
private let accepted = Response(status: 204)
private let lost = Response(status: 0)

private enum EnrollmentPause: CaseIterable {
    case challengeResponse, keyGeneration, attestation, serverUnavailable
}

private actor Backend: Transport, Device {
    let endpoint = URL(filePath: "/synthetic")
    let version: String
    var responses: [Response]
    var requests: [(Route, Data)] = []
    var keys = 0
    var attestations: [String] = []
    var failure: DCError.Code?
    var gate: Bool
    var submissions: [String] {
        requests.filter { $0.0 == .submit }.map { String(decoding: $0.1, as: UTF8.self) }
    }

    init(_ responses: [Response], version: String = "1.2.3", failure: DCError.Code? = nil, gate: Bool = true) {
        self.responses = responses
        self.version = version
        self.failure = failure
        self.gate = gate
    }

    var verificationAttempts = 0
    var failOnce = false
    let submitted = AsyncStream<Void>.makeStream()
    func failFirstVerification() { failOnce = true }
    let checking = AsyncStream<Void>.makeStream()
    let releaseCheck = AsyncStream<Void>.makeStream()
    var pause = false
    func pauseVerification() { pause = true }
    func eligible() async throws -> Bool {
        if pause {
            checking.continuation.finish()
            for await _ in releaseCheck.stream {}
        }
        verificationAttempts += 1
        if failOnce {
            failOnce = false
            throw URLError(.notConnectedToInternet)
        }
        return gate
    }
    let reserved = AsyncStream<Void>.makeStream()
    let releaseReservation = AsyncStream<Void>.makeStream()
    var pauseAt: EnrollmentPause?
    func pauseReservation(at stage: EnrollmentPause) { pauseAt = stage }
    func waitForRelease() async {
        reserved.continuation.finish()
        for await _ in releaseReservation.stream {}
    }
    func generateKey() async -> String {
        keys += 1
        if pauseAt == .keyGeneration { await waitForRelease() }
        return keyID
    }
    func attest(key: String, challenge: String) async throws -> Data {
        if pauseAt == .attestation || pauseAt == .serverUnavailable { await waitForRelease() }
        attestations.append(key + challenge)
        if let failure {
            self.failure = nil
            throw DCError(failure)
        }
        return Data([1, 2, 3])
    }

    func post(_ route: Route, body: Data) async throws -> Response {
        requests.append((route, body))
        if route == .challenge && pauseAt == .challengeResponse { await waitForRelease() }
        if route == .submit { submitted.continuation.finish() }
        guard !responses.isEmpty else {
            Issue.record("Unexpected \(route.rawValue) request")
            return Response(status: 400)
        }
        let response = responses.removeFirst()
        if response.status == 0 { throw URLError(.networkConnectionLost) }
        return response
    }
}

private struct Fixture {
    let vault = Vault()
    let clock = OSAllocatedUnfairLock(initialState: Date(timeIntervalSince1970: 1_797_897_600))

    func advance(_ seconds: TimeInterval) {
        clock.withLock { $0.addTimeInterval(seconds) }
    }

    func client(_ api: Backend, transport: (any Transport)? = nil) -> AnalyticsClient<Demo> {
        AnalyticsClient(
            storage: vault, device: api, transport: transport ?? api,
            now: { clock.withLock { $0 } }, jitter: { _ in 1 })
    }
}

@Test(arguments: [nil, Choice.off])
func defaultOffNeverTouchesTheVaultOrNetwork(choice: Choice?) async throws {
    let fixture = Fixture()
    fixture.vault.memory.withLock { $0.choice = choice }
    let api = Backend([])
    let client = fixture.client(api)
    try await client.resume()
    try await client.record(.posted)
    try await client.flush()
    #expect(await client.consent == nil)
    #expect(fixture.vault.memory.withLock { $0.operations } == 0)
    #expect(await api.verificationAttempts == 0)
    #expect(await api.requests.isEmpty)
}

@Test func offlineChallengePreservesVerifiedChoiceAndPlanAcrossUpgrade() async throws {
    let fixture = Fixture()
    let blocked = fixture.client(Backend([lost]))
    try await blocked.enable()
    try await blocked.flush()
    await blocked.suspend()
    fixture.advance(8 * 86400)
    let api = Backend([challenge, grants, accepted], version: "2.0.0")
    let client = AnalyticsClient<UpdatedDemo>(
        storage: fixture.vault, device: api, transport: api, now: { fixture.clock.withLock { $0 } })
    try await client.resume()
    try await client.record(.exported)
    try await client.flush()
    let requests = await api.requests
    let first = try #require(requests.first)
    let json = try #require(JSONSerialization.jsonObject(with: first.1) as? [String: Any])
    #expect(first.0 == .challenge)
    #expect(Set(json.keys) == [
        "platform", "environment", "appVersion", "participationWeek", "planVersion", "planDigest", "eventIds",
    ])
    #expect(json["platform"] as? String == "ios")
    #expect(json["environment"] as? String == "production")
    #expect(json["appVersion"] as? String == "1.2.3")
    #expect(json["participationWeek"] as? String == "2026-W52")
    #expect(json["planVersion"] as? Int == 2)
    #expect(json["planDigest"] as? String == Demo.planDigest)
    let ids = try #require(json["eventIds"] as? [String])
    #expect(Set(ids).count == 3)
    #expect(
        ids.allSatisfy {
            $0.wholeMatch(of: #/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/#) != nil
        })
    let second = try #require(requests.first(where: { $0.0 == .enroll }))
    let evidence = try #require(JSONSerialization.jsonObject(with: second.1) as? [String: Any])
    #expect(Set(evidence.keys) == ["keyId", "challenge", "attestation", "eventIds"])
    #expect(evidence["keyId"] as? String == keyID)
    #expect(evidence["challenge"] as? String == "example")
    #expect(evidence["eventIds"] as? [String] == ids)
    #expect(evidence["attestation"] as? String == "AQID")
    #expect(await api.submissions == [#"{"grant":"A"}"#])
}

@Test func denominatorMustBeAcknowledgedBeforeQueuedEventsSurviveRelaunch() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, lost, accepted, accepted])
    let client = fixture.client(api)
    try await client.enable()
    try await client.record(.posted)
    try await client.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#])
    await client.suspend()
    fixture.advance(1)
    let next = fixture.client(api)
    try await next.resume()
    try await next.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"A"}"#, #"{"grant":"B"}"#])
    try await next.record(.posted)
    try await next.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"A"}"#, #"{"grant":"B"}"#])
}

@Test func onlyAppleServerUnavailableRepeatsAttestationAndLostEnrollmentReplaysBytes() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, lost, grants, accepted], failure: .serverUnavailable)
    let client = fixture.client(api)
    try await client.enable()
    try await client.flush()
    fixture.advance(1)
    try await client.flush()
    await client.suspend()
    fixture.advance(1)
    let restored = fixture.client(api)
    try await restored.resume()
    try await restored.flush()
    #expect(await api.keys == 1)
    #expect(await api.attestations == [keyID + "example", keyID + "example"])
    let attempts = await api.requests.filter { $0.0 == .enroll }.map(\.1)
    try #require(attempts.count == 2)
    #expect(attempts[0] == attempts[1])
    #expect(await api.submissions == [#"{"grant":"A"}"#])
}

@Test(arguments: [400, 401, 409, 413, 415])
func terminalFailureBlocksTheRestOfTheInstallation(status: Int) async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, Response(status: status)])
    let client = fixture.client(api)
    try await client.enable()
    try await client.flush()
    fixture.advance(86400)
    try await client.flush()
    #expect(await client.consent == nil)
    try await client.disable()
    await #expect(throws: ClientError.collectionUnavailable) { try await client.enable() }
    #expect(try fixture.vault.choice() == .off)
    try await client.record(.posted)
    try await client.flush()
    #expect(await api.keys == 1)
    #expect(await api.submissions == [#"{"grant":"A"}"#])
}

@Test func expiredRecoveryDoesNotGenerateAnotherKey() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, lost])
    let client = fixture.client(api)
    try await client.enable()
    try await client.flush()
    fixture.advance(300)
    try await client.flush()
    let stored = try #require(fixture.vault.load())
    #expect(stored.enrollment == .closed)
    #expect(stored.pending.isEmpty)
    #expect(await client.consent == nil)
    try await client.disable()
    await #expect(throws: ClientError.collectionUnavailable) { try await client.enable() }
    #expect(try fixture.vault.choice() == .off)
    try await client.flush()
    #expect(await api.keys == 1)
    #expect(await api.requests.map(\.0) == [.challenge, .enroll])
}

@Test func duplicateGrantKeyRejectsTheEntireResponse() async throws {
    let invalid = Data(
        """
        {"expiresAt":1829952000,"grants":[
         {"key":"joined","grant":"A"},{"key":"posted","grant":"B"},{"key":"posted","grant":"C"}]}
        """.utf8)
    let fixture = Fixture()
    let api = Backend([challenge, Response(status: 200, body: invalid)])
    let client = fixture.client(api)
    try await client.enable()
    try await client.flush()
    #expect(await api.submissions.isEmpty)
    #expect(fixture.vault.load()?.grants.isEmpty == true)
}

@Test func retryAfterDelaysOnlyThatGrantWithoutExtendingItsDeadline() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, Response(status: 429, retryAfter: "900"), accepted, lost])
    let client = fixture.client(api)
    try await client.enable()
    try await client.flush()
    fixture.advance(100 * 86400)
    try await client.record(.posted)
    try await client.flush()
    fixture.advance(899)
    try await client.record(.shared)
    try await client.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"B"}"#, #"{"grant":"C"}"#])
    fixture.advance(1)
    try await client.flush()
    fixture.advance(14 * 86400 - 900)
    try await client.record(.posted)
    try await client.flush()
    #expect(await api.submissions.last == #"{"grant":"B"}"#)
    #expect(await api.submissions.count == 4)
    #expect(fixture.vault.load()?.grants.isEmpty == true)
}

@Test(arguments: [true, false])
func unusedGrantExpiresAtTheExclusiveWeekAnniversary(withdrawn: Bool) async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted])
    let client = fixture.client(api)
    try await client.enable()
    try await client.flush()
    if withdrawn { try await client.disable() }
    fixture.advance(371 * 86400)
    #expect(await client.consent == nil)
    await #expect(throws: ClientError.collectionUnavailable) { try await client.enable() }
    #expect(fixture.vault.load()?.enrollment == .closed)
    #expect(fixture.vault.load()?.grants.isEmpty == true)
    fixture.advance(-1)
    try await client.record(.posted)
    try await client.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#])
}

@Test func failedWithdrawalCleanupFinishesBeforeAnyResumeOrNewChoice() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, lost, accepted])
    let client = fixture.client(api)
    try await client.enable()
    try await client.record(.posted)
    try await client.flush()
    let original = await client.consent?.original
    fixture.vault.memory.withLock { $0.rejectWrites = true }
    await #expect(throws: CocoaError.self) { try await client.disable() }
    fixture.vault.memory.withLock { $0.rejectWrites = false }
    fixture.advance(300)
    let next = fixture.client(api)
    try await next.resume()
    #expect(await next.consent == nil)
    #expect(fixture.vault.load()?.grants == ["shared": "C"])
    try await next.enable()
    #expect(await next.consent?.original == original)
    #expect(await next.consent?.current == original?.addingTimeInterval(300))
    try await next.record(.posted)
    try await next.record(.shared)
    try await next.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"B"}"#, #"{"grant":"C"}"#])
}

private actor Suspended: Transport {
    let endpoint = URL(filePath: "/synthetic")
    let started = AsyncStream<Void>.makeStream()
    let cancelled = AsyncStream<Void>.makeStream()

    func post(_ route: Route, body: Data) async -> Response {
        started.continuation.finish()
        let stream = AsyncStream<Void>.makeStream()
        for await _ in stream.stream {}
        cancelled.continuation.finish()
        return challenge
    }
}

@Test(.timeLimit(.minutes(1))) func withdrawingDuringChallengeCancelsAndIgnoresLateSuccess() async throws {
    let fixture = Fixture()
    let api = Backend([])
    let network = Suspended()
    let client = fixture.client(api, transport: network)
    try await client.enable()
    for await _ in network.started.stream {}
    try await client.disable()
    for await _ in network.cancelled.stream {}
    #expect(await api.keys == 0)
    #expect(await client.consent == nil)
    #expect(fixture.vault.load()?.pending.isEmpty == true)
}

@Test func withdrawalWithMissingInstallationResumesOff() async throws {
    let fixture = Fixture()
    try fixture.vault.setChoice(.withdrawing)
    let client = fixture.client(Backend([]))
    try await client.resume()
    #expect(await client.consent == nil)
    #expect(try fixture.vault.choice() == .off)
}

@Test func failedChoiceWritesStillRevokePendingAttemptsAcrossLaunches() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, lost])
    let client = fixture.client(api)
    try await client.enable()
    try await client.record(.posted)
    try await client.flush()
    fixture.vault.memory.withLock { $0.rejectChoice = true }
    await #expect(throws: CocoaError.self) { try await client.disable() }
    #expect(await client.consent == nil)
    fixture.vault.memory.withLock { $0.rejectChoice = false }
    fixture.advance(300)
    let next = fixture.client(api)
    try await next.resume()
    #expect(await next.consent == nil)
    try await next.enable()
    try await next.record(.posted)
    try await next.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"B"}"#])
}

@Test func withdrawalBeforeParticipationAttemptDiscardsIssuedGrants() async throws {
    let fixture = Fixture()
    let client = fixture.client(Backend([lost]))
    try await client.enable()
    try await client.flush()
    await client.suspend()
    fixture.vault.memory.withLock {
        $0.installation?.enrollment = .ready
        $0.installation?.grants = ["joined": "A", "posted": "B", "shared": "C"]
    }
    try await client.disable()
    let stored = try #require(fixture.vault.load())
    #expect(stored.grants.isEmpty)
    #expect(stored.enrollment == .closed)
}

@Test func withdrawalDeduplicatesUnsentReportsAndRetainsOnlyNeverQueuedGrants() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, accepted])
    let client = fixture.client(api)
    try await client.enable()
    try await client.flush()
    await client.suspend()
    try await client.record(.posted)
    try await client.disable()
    #expect(fixture.vault.load()?.grants == ["shared": "C"])
    fixture.advance(86400)
    try await client.enable(alreadyReached: [.posted, .shared])
    try await client.record(.posted)
    try await client.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"C"}"#])
}

@Test func orphanedParticipationCannotGetANewWindowAfterFailedEnable() async throws {
    let fixture = Fixture()
    let client = fixture.client(Backend([lost]))
    fixture.vault.memory.withLock { $0.rejectChoice = true }
    await #expect(throws: CocoaError.self) { try await client.enable(alreadyReached: [.posted]) }
    #expect(await client.consent == nil)
    let stored = try #require(fixture.vault.load())
    #expect(stored.pending.isEmpty)
    #expect(stored.optedInAt == nil)
    #expect(stored.enrollment == .closed)
    fixture.vault.memory.withLock { $0.rejectChoice = false }
    fixture.advance(86400)
    try await client.resume()
    #expect(await client.consent == nil)
    await #expect(throws: ClientError.collectionUnavailable) { try await client.enable() }
    #expect(await client.consent == nil)
}

@Test(arguments: [DCError.Code.invalidKey, .serverUnavailable])
func terminalOrExpiredAppleFailureNeverAttestsAgain(code: DCError.Code) async throws {
    let fixture = Fixture()
    let api = Backend([challenge], failure: code)
    let client = fixture.client(api)
    try await client.enable()
    try await client.flush()
    await client.suspend()
    fixture.advance(code == .serverUnavailable ? 300 : 1)
    let next = fixture.client(api)
    try await next.resume()
    try await next.flush()
    #expect(await api.keys == 1)
    #expect(await api.attestations == [keyID + "example"])
    #expect(fixture.vault.load()?.pending.isEmpty == true)
}

@Test func interruptedKeyReservationDoesNotAttestOnRelaunch() async throws {
    let fixture = Fixture()
    let blocked = fixture.client(Backend([lost]))
    try await blocked.enable()
    try await blocked.flush()
    await blocked.suspend()
    fixture.vault.memory.withLock { $0.installation?.enrollment = .reserved }
    let api = Backend([])
    let next = fixture.client(api)
    try await next.resume()
    try await next.flush()
    #expect(await api.keys == 0)
    #expect(await api.attestations.isEmpty)
    #expect(fixture.vault.load()?.pending.isEmpty == true)
}

@Test func retryAfterRequiresDecimalSecondsOrHTTPDate() {
    let now = Date(timeIntervalSince1970: 0)
    for invalid in ["inf", "NaN", "1.5", "+42", "1e2", String(repeating: "9", count: 400)] {
        #expect(Response(status: 429, retryAfter: invalid).minimumDelay(from: now) == 0)
    }
    let date = "Thu, 01 Jan 1970 00:01:00 GMT"
    #expect(Response(status: 429, retryAfter: date).minimumDelay(from: now) == 60)
}

@Test func duplicateClientsCannotReleaseTheFirstLease() throws {
    let origin = try #require(URL(string: "https://example.org:8443/"))
    let client = try AnalyticsClient<Demo>(baseURL: origin)
    withExtendedLifetime(client) {
        for _ in 0..<2 {
            #expect(throws: ClientError.alreadyInUse) { try AnalyticsClient<Demo>(baseURL: origin) }
        }
    }
}

@Test(arguments: [
    "http://example.org", "https:///no-host", "https://user:pass@example.org",
    "https://example.org/path", "https://example.org?token=abc", "https://example.org#fragment",
    "https://example.org:65536", "https://example.org:", "https://example.org:99999999999999999999999",
    "https://[xyz]", "https://foo..test",
])
func onlyHTTPSOriginsAreAccepted(input: String) throws {
    let url = try #require(URL(string: input))
    #expect(throws: ClientError.invalidBaseURL) { try AnalyticsClient<Demo>(baseURL: url) }
}

private final class RedirectProtocol: URLProtocol, @unchecked Sendable {
    static let requests = OSAllocatedUnfairLock(initialState: [URL]())
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url else { return }
        Self.requests.withLock { $0.append(url) }
        guard url.host == "origin.invalid", let other = URL(string: "https://other.invalid"),
            let response = HTTPURLResponse(
                url: url, statusCode: 307, httpVersion: nil,
                headerFields: ["Location": other.absoluteString])
        else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        var redirected = request
        redirected.url = other
        client?.urlProtocol(self, wasRedirectedTo: redirected, redirectResponse: response)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@Test func redirectCannotForwardGrant() async throws {
    let origin = try #require(URL(string: "https://origin.invalid"))
    let transport = try NativeTransport(app: Demo.appID, baseURL: origin, protocolClasses: [RedirectProtocol.self])
    let response = try await transport.post(.submit, body: Data(#"{"grant":"A"}"#.utf8))
    #expect(response.status == 307)
    #expect(RedirectProtocol.requests.withLock { $0 } == [transport.endpoint.appending(path: "submit")])
}

@Test func changedServiceCannotReceivePreviouslyQueuedGrants() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, lost])
    let client = fixture.client(api)
    try await client.enable()
    try await client.record(.posted)
    try await client.flush()
    await client.suspend()
    let origin = try #require(URL(string: "https://example.net"))
    let newService = try NativeTransport(app: Demo.appID, baseURL: origin)
    #expect(newService.endpoint.absoluteString == "https://example.net/v1/apps/demo/native/events/v2/")
    let next = fixture.client(Backend([]), transport: newService)
    await #expect(throws: ClientError.changedEndpoint) { try await next.resume() }
    #expect(await next.consent == nil)
    try await next.disable()
    await #expect(throws: ClientError.changedEndpoint) { try await next.enable() }
}

@Test(arguments: [true, false])
func failedFirstCheckCannotTransferConsentOrEventsToProduction(transient: Bool) async throws {
    let fixture = Fixture()
    let api = Backend([], gate: transient)
    if transient { await api.failFirstVerification() }
    let client = fixture.client(api)
    await #expect(throws: ClientError.distributionUnverified) { try await client.enable() }
    try await client.record(.posted)
    try await client.flush()
    #expect(try fixture.vault.choice() == nil)
    #expect(fixture.vault.memory.withLock { $0.firstSave } == nil)
    #expect(await api.requests.isEmpty)

    fixture.advance(86400)
    let production = Backend([challenge, grants, accepted])
    let next = fixture.client(production)
    try await next.resume()
    try await next.flush()
    #expect(await next.consent == nil)
    #expect(await production.verificationAttempts == 0)
    try await next.enable()
    try await next.flush()
    #expect(await next.consent?.original == fixture.clock.withLock { $0 })
    #expect(await production.submissions == [#"{"grant":"A"}"#])
}

@Test func unverifiedReactivationLeavesUnusedGrantsOffUntilExplicitProductionOptIn() async throws {
    let fixture = Fixture()
    let first = fixture.client(Backend([challenge, grants, accepted]))
    try await first.enable()
    try await first.flush()
    try await first.disable()

    let testBuild = fixture.client(Backend([], gate: false))
    await #expect(throws: ClientError.distributionUnverified) { try await testBuild.enable() }
    let api = Backend([accepted])
    let next = fixture.client(api)
    try await next.resume()
    #expect(await next.consent == nil)
    try await next.enable()
    try await next.record(.posted)
    try await next.flush()
    #expect(await api.submissions == [#"{"grant":"B"}"#])
}

@Test(.timeLimit(.minutes(1))) func withdrawalDuringVerificationRejectsLateSuccess() async throws {
    let fixture = Fixture()
    let api = Backend([])
    await api.pauseVerification()
    let client = fixture.client(api)
    let enabling = Task { try await client.enable() }
    for await _ in api.checking.stream {}
    await #expect(throws: ClientError.distributionUnverified) { try await client.record(.posted) }
    try await client.disable()
    await #expect(throws: CancellationError.self) { try await enabling.value }
    #expect(try fixture.vault.choice() == .off)
    #expect(fixture.vault.load() == nil)
    #expect(await api.requests.isEmpty)
}

@Test(.timeLimit(.minutes(1))) func restoredQueueSurvivesTestBuildAndStoreFailureWithoutNewEvents() async throws {
    let fixture = Fixture()
    let first = fixture.client(Backend([challenge, grants, accepted]))
    try await first.enable()
    try await first.flush()
    await first.suspend()
    try await first.record(.posted)

    let testBuild = fixture.client(Backend([], gate: false))
    try await testBuild.resume()
    await #expect(throws: ClientError.distributionUnverified) { try await testBuild.record(.shared) }
    await testBuild.suspend()

    let api = Backend([accepted])
    await api.failFirstVerification()
    let client = fixture.client(api)
    try await client.resume()
    await #expect(throws: ClientError.distributionUnverified) { try await client.record(.shared) }
    #expect(await api.requests.isEmpty)
    #expect(await api.verificationAttempts == 1)
    fixture.advance(1)
    for await _ in api.submitted.stream {}
    try await client.flush()
    #expect(await api.verificationAttempts == 2)
    #expect(await api.submissions == [#"{"grant":"B"}"#])
}

@Test(arguments: [true, false])
func withdrawalClearsPendingDespiteMissingOrUnreadableChoice(unreadable: Bool) async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, lost])
    let client = fixture.client(api)
    try await client.enable()
    try await client.record(.posted)
    try await client.flush()
    await client.suspend()
    fixture.vault.memory.withLock {
        if unreadable { $0.rejectRead = true } else { $0.choice = nil }
    }
    try await fixture.client(api).disable()
    fixture.vault.memory.withLock { $0.rejectRead = false }
    #expect(try fixture.vault.choice() == .off)
    let stored = try #require(fixture.vault.load())
    #expect(stored.pending.isEmpty)
    #expect(stored.optedInAt == nil)
    #expect(stored.grants == ["shared": "C"])
}

@Test func newOptInAfterMissingChoiceDoesNotReplayOrphanedReports() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, lost])
    let client = fixture.client(api)
    try await client.enable()
    try await client.record(.posted)
    try await client.flush()
    await client.suspend()
    try await client.record(.shared)
    fixture.vault.memory.withLock { $0.choice = nil }
    fixture.advance(30)
    let restored = fixture.client(api)
    try await restored.enable()
    try await restored.record(.posted)
    try await restored.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"B"}"#])
    try await restored.record(.shared)
    try await restored.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"B"}"#])
}

@Test(arguments: [true, false])
func interruptedOptInCleansUpDurablyOnWithdrawalOrRetry(withdraw: Bool) async throws {
    let fixture = Fixture()
    let api = Backend([])
    let first = fixture.client(Backend([lost]))
    try await first.enable(alreadyReached: [.posted])
    try await first.flush()
    await first.suspend()
    // Simulate process death between installation and choice writes.
    fixture.vault.memory.withLock { $0.choice = .off }
    let next = fixture.client(api)
    if withdraw {
        try await next.disable()
    } else {
        await #expect(throws: ClientError.collectionUnavailable) { try await next.enable() }
    }
    let stored = try #require(fixture.vault.load())
    #expect(stored.pending.isEmpty)
    #expect(stored.optedInAt == nil)
    #expect(try fixture.vault.choice() == .off)
    #expect(await api.requests.isEmpty)
}

@Test(.timeLimit(.minutes(1))) func concurrentResumeAndEnableShareVerificationAndEnrollment() async throws {
    let fixture = Fixture()
    let first = fixture.client(Backend([lost]))
    try await first.enable()
    try await first.flush()
    await first.suspend()
    let original = try #require(await first.consent)
    fixture.advance(60)

    let api = Backend([challenge, grants, accepted])
    await api.pauseVerification()
    let client = fixture.client(api)
    let resuming = Task { try await client.resume() }
    for await _ in api.checking.stream {}

    // Hold the client actor until enable joins the waiting verification.
    func enableDuringCheck(_ client: isolated AnalyticsClient<Demo>) async throws {
        api.releaseCheck.continuation.finish()
        try await client.enable()
    }
    try await enableDuringCheck(client)
    try await resuming.value
    try await client.flush()
    #expect(await client.consent == original)
    #expect(await api.verificationAttempts == 1)
    #expect(await api.keys == 1)
    #expect(await api.requests.filter { $0.0 == .enroll }.count == 1)
    #expect(await api.submissions == [#"{"grant":"A"}"#])
}

private let fortnight: TimeInterval = 14 * 86400

@Test(arguments: [-1, 0, 1], [false, true])
func coldStartHonorsEarlierOfDetectionWindowAndGrantExpiry(offset: Int, nearExpiry: Bool) async throws {
    let fixture = Fixture()
    let first = fixture.client(Backend([challenge, grants, accepted]))
    try await first.enable()
    try await first.flush()
    await first.suspend()
    fixture.advance((nearExpiry ? 370 : 90) * 86400)
    try await first.record(.posted)
    fixture.advance(100)
    try await first.record(.posted)
    fixture.advance((nearExpiry ? 86400 : fortnight) - 100 + Double(offset))
    let api = Backend(offset < 0 ? [accepted] : [])
    let next = fixture.client(api)
    try await next.resume()
    try await next.flush()
    try await next.record(.posted)
    try await next.flush()
    #expect(await api.submissions == (offset < 0 ? [#"{"grant":"B"}"#] : []))
    #expect(fixture.vault.load()?.grants["posted"] == nil)
}

private enum ExpiryObservation: CaseIterable {
    case unsupportedResume, offlineResume, unsupportedRecord, unsupportedFlush, suspendedFlush, offlineRetry
}

@Test(.timeLimit(.minutes(1)), arguments: ExpiryObservation.allCases)
private func failedVerificationCannotReviveExpiredReportsAfterClockRollback(
    observation: ExpiryObservation
) async throws {
    let fixture = Fixture()
    let first = fixture.client(Backend([challenge, grants, accepted]))
    try await first.enable()
    try await first.flush()
    await first.suspend()
    try await first.record(.posted)
    let onResume = observation == .unsupportedResume || observation == .offlineResume
    fixture.advance(onResume ? fortnight : fortnight - 2)
    let unavailable = Backend([], gate: false)
    if observation == .offlineResume || observation == .offlineRetry {
        await unavailable.failFirstVerification()
    }
    let restored = fixture.client(unavailable)
    try await restored.resume()
    if !onResume { #expect(fixture.vault.load()?.pending["posted"] != nil) }
    switch observation {
    case .unsupportedResume, .offlineResume: break
    case .unsupportedRecord:
        fixture.advance(2)
        await #expect(throws: ClientError.distributionUnverified) { try await restored.record(.shared) }
    case .unsupportedFlush, .suspendedFlush:
        if observation == .suspendedFlush { await restored.suspend() }
        fixture.advance(2)
        try await restored.flush()
    case .offlineRetry:
        await unavailable.pauseVerification()
        await unavailable.failFirstVerification()
        fixture.advance(1)
        let retry = Task { try await restored.flush() }
        for await _ in unavailable.checking.stream {}
        fixture.advance(1)
        unavailable.releaseCheck.continuation.finish()
        try await retry.value
        #expect(await unavailable.verificationAttempts == 2)
    }
    await restored.suspend()
    #expect(fixture.vault.load()?.pending.isEmpty == true)
    fixture.advance(-1)
    let production = Backend([accepted])
    let next = fixture.client(production)
    try await next.resume()
    try await next.record(.posted)
    try await next.flush()
    #expect(await production.requests.isEmpty)
}

@Test func offlineEnrollmentAndLostParticipationAcknowledgementConsumeOneWindow() async throws {
    let fixture = Fixture()
    let api = Backend([lost, challenge, grants, lost])
    let client = fixture.client(api)
    try await client.enable(alreadyReached: [.posted, .posted])
    try await client.flush()
    await client.suspend()
    let saved = try #require(fixture.vault.load())
    #expect(saved.pending["posted"]?.deliveryDeadline == saved.original.addingTimeInterval(fortnight))
    fixture.advance(fortnight - 2)
    try await client.enable(alreadyReached: [.shared])
    try await client.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#])
    #expect(fixture.vault.load()?.pending["shared"] == nil)
    await client.suspend()
    fixture.advance(2)
    let next = fixture.client(api)
    try await next.resume()
    try await next.flush()
    #expect(fixture.vault.load()?.enrollment == .closed)
    #expect(fixture.vault.load()?.pending.isEmpty == true)
}

@Test(.timeLimit(.minutes(1))) func restoredVerificationCannotReleaseExpiredParticipation() async throws {
    let fixture = Fixture()
    let first = fixture.client(Backend([lost]))
    try await first.enable(alreadyReached: [.posted])
    try await first.flush()
    await first.suspend()
    fixture.advance(fortnight - 1)
    let api = Backend([])
    await api.pauseVerification()
    let client = fixture.client(api)
    let resuming = Task { try await client.resume() }
    for await _ in api.checking.stream {}
    fixture.advance(1)
    api.releaseCheck.continuation.finish()
    try await resuming.value
    try await client.flush()
    #expect(await api.requests.isEmpty)
    #expect(fixture.vault.load()?.enrollment == .closed)
}

@Test func oldPendingWithoutEnqueueBoundCannotRestartOnUpgrade() async throws {
    let fixture = Fixture()
    let first = fixture.client(Backend([challenge, grants, accepted]))
    try await first.enable()
    try await first.flush()
    await first.suspend()
    try await first.record(.posted)
    let saved = try JSONEncoder().encode(fixture.vault.load())
    let legacy = String(decoding: saved, as: UTF8.self)
        .replacingOccurrences(of: "deliveryDeadline", with: "deadline")
    try fixture.vault.save(JSONDecoder().decode(Installation.self, from: Data(legacy.utf8)))
    let api = Backend([])
    let next = fixture.client(api)
    try await next.resume()
    try await next.record(.posted)
    try await next.flush()
    #expect(await api.requests.isEmpty)
    #expect(fixture.vault.load()?.grants == ["shared": "C"])
}

@Test func transientFailureAllowsFreshVerifiedSnapshotOnSameClient() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, accepted])
    await api.failFirstVerification()
    let client = fixture.client(api)
    await #expect(throws: ClientError.distributionUnverified) {
        try await client.enable(alreadyReached: [.posted])
    }
    #expect(fixture.vault.load() == nil)
    #expect(try fixture.vault.choice() == nil)
    fixture.advance(60)
    try await client.enable(alreadyReached: [.shared])
    try await client.flush()
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"C"}"#])
}

@Test func withdrawalBeforeEnrollmentPermanentlyRetiresParticipation() async throws {
    let fixture = Fixture()
    let api = Backend([lost])
    let client = fixture.client(api)
    try await client.enable(alreadyReached: [.posted])
    try await client.flush()
    try await client.disable()
    try await client.disable()
    await #expect(throws: ClientError.collectionUnavailable) {
        try await client.enable(alreadyReached: [.posted])
    }
    #expect(await client.consent == nil)
    #expect(try fixture.vault.choice() == .off)
    #expect(fixture.vault.load()?.pending.isEmpty == true)
    #expect(await api.requests.count == 1)
}

@Test(arguments: [true, false])
func legacyGrantWithUnknownQueueHistoryCannotBeReused(enabled: Bool) async throws {
    let fixture = Fixture()
    let first = fixture.client(Backend([challenge, grants, accepted]))
    try await first.enable()
    try await first.flush()
    await first.suspend()
    if !enabled { try await first.disable() }
    // Older withdrawals left B available even if it had already been queued.
    let saved = try JSONEncoder().encode(fixture.vault.load())
    var legacy = try #require(JSONSerialization.jsonObject(with: saved) as? [String: Any])
    legacy.removeValue(forKey: "retentionVersion")
    let data = try JSONSerialization.data(withJSONObject: legacy)
    try fixture.vault.save(JSONDecoder().decode(Installation.self, from: data))
    fixture.advance(20 * 86400)
    let api = Backend([])
    let next = fixture.client(api)
    try await next.resume()
    #expect(await next.consent == nil)
    await #expect(throws: ClientError.collectionUnavailable) {
        try await next.enable(alreadyReached: [.posted])
    }
    #expect(fixture.vault.load()?.enrollment == .closed)
    #expect(fixture.vault.load()?.grants.isEmpty == true)
    try await next.record(.posted)
    try await next.flush()
    #expect(await api.requests.isEmpty)
}

@Test(.timeLimit(.minutes(1)), arguments: [true, false])
func suspendedReservationIsClosedImmediatelyOnResume(duringGeneration: Bool) async throws {
    let fixture = Fixture()
    let api = Backend([challenge])
    await api.pauseReservation(at: duringGeneration ? .keyGeneration : .attestation)
    let client = fixture.client(api)
    try await client.enable()
    for await _ in api.reserved.stream {}
    defer { api.releaseReservation.continuation.finish() }
    func interrupt(_ client: isolated AnalyticsClient<Demo>) async throws {
        #expect(client.consent != nil)
        client.suspend()
        try await client.resume()
        #expect(client.consent == nil)
        #expect(fixture.vault.load()?.enrollment == .closed)
    }
    try await interrupt(client)
    #expect(await api.keys == 1)
}

@Test(.timeLimit(.minutes(1))) func concurrentFirstOptInsDeliverOnlyTheFirstSnapshot() async throws {
    let fixture = Fixture()
    let api = Backend([challenge, grants, accepted, accepted])
    await api.pauseVerification()
    let client = fixture.client(api)
    let first = Task { try await client.enable(alreadyReached: [.posted]) }
    for await _ in api.checking.stream {}
    func joinVerification(_ client: isolated AnalyticsClient<Demo>) async throws {
        api.releaseCheck.continuation.finish()
        try await client.enable(alreadyReached: [.shared])
    }
    try await joinVerification(client)
    try await first.value
    let snapshot = try #require(fixture.vault.memory.withLock { $0.firstSave })
    #expect(Set(snapshot.pending.keys) == ["joined", "posted"])
    try await client.flush()
    #expect(await api.verificationAttempts == 1)
    #expect(await api.submissions == [#"{"grant":"A"}"#, #"{"grant":"B"}"#])
}

@Test(.timeLimit(.minutes(1)), arguments: EnrollmentPause.allCases)
private func lateEnrollmentCallbackCannotReopenExpiredParticipation(stage: EnrollmentPause) async throws {
    let fixture = Fixture()
    let offline = fixture.client(Backend([lost]))
    try await offline.enable()
    try await offline.flush()
    await offline.suspend()
    fixture.advance(14 * 86400 - 10)

    let api = Backend([challenge], failure: stage == .serverUnavailable ? .serverUnavailable : nil)
    await api.pauseReservation(at: stage)
    let client = fixture.client(api)
    try await client.resume()
    for await _ in api.reserved.stream {}
    defer { api.releaseReservation.continuation.finish() }
    #expect(await client.consent != nil)
    fixture.advance(10)
    try await client.record(.posted)
    #expect(fixture.vault.load()?.enrollment == .closed)
    #expect(await client.consent == nil)

    // A clock correction makes the old challenge appear valid again.
    fixture.advance(-10)
    api.releaseReservation.continuation.finish()
    try await client.flush()
    #expect(fixture.vault.load()?.enrollment == .closed)
    #expect(await client.consent == nil)
    await client.suspend()
    let relaunched = fixture.client(api)
    try await relaunched.resume()
    try await relaunched.flush()
    #expect(await relaunched.consent == nil)
    #expect(fixture.vault.load()?.enrollment == .closed)
    #expect(await api.requests.map(\.0) == [.challenge])
    #expect(await api.keys == (stage == .challengeResponse ? 0 : 1))
    let attestationStarted = stage == .attestation || stage == .serverUnavailable
    #expect(await api.attestations.count == (attestationStarted ? 1 : 0))
}
