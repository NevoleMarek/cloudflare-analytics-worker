import DeviceCheck
import Foundation

public enum ClientError: Error {
    case changedEndpoint, invalidBaseURL, alreadyInUse, invalidPlan, invalidVersion, invalidDate,
        missingInstallation, distributionUnverified, collectionUnavailable
}

public actor AnalyticsClient<Event: AnalyticsEvent> {
    private let storage: any Storage
    private let device: any Device
    private let transport: any Transport
    private let now: @Sendable () -> Date
    private let jitter: @Sendable (TimeInterval) -> TimeInterval
    private let lease: Lease?

    private var state: Installation?
    private var worker: Task<Void, Error>?
    private var timer: Task<Void, Never>?

    private enum Distribution {
        case unchecked(Retry)
        case checking(Task<Void, Error>)
        case eligible, ineligible
    }

    private var distribution = Distribution.unchecked(Retry())
    private var foreground = false

    /// Effective consent. A permanently closed or expired installation cannot collect.
    public var consent: Consent? {
        guard var value = state else { return nil }
        value.prune(now: now())
        if case .reserved = value.enrollment, worker == nil { return nil }
        return value.enrollment == .closed ? nil : value.consent
    }

    public init(baseURL: URL) throws {
        try self.init(baseURL: baseURL, device: AppStoreDevice())
    }

    init(baseURL: URL, device: any Device, protocolClasses: [AnyClass]? = nil) throws {
        func validKey(_ key: String) -> Bool {
            key.utf8.count <= 48 && key.wholeMatch(of: #/[a-z][a-z0-9]*(?:_[a-z0-9]+)*/#) != nil
        }
        guard validKey(Event.appID),
            Event.planDigest.wholeMatch(of: #/[a-f0-9]{64}/#) != nil,
            (1...65535).contains(Event.planVersion), (1...128).contains(Event.orderedKeys.count),
            Set(Event.orderedKeys).count == Event.orderedKeys.count,
            Event.orderedKeys.contains(Event.participationKey),
            Event.orderedKeys.allSatisfy(validKey)
        else { throw ClientError.invalidPlan }
        guard device.version.wholeMatch(of: #/[0-9]{1,5}(\.[0-9]{1,5}){2}/#) != nil else {
            throw ClientError.invalidVersion
        }
        self.init(
            storage: DeviceStorage(app: Event.appID), device: device,
            transport: try NativeTransport(app: Event.appID, baseURL: baseURL, protocolClasses: protocolClasses),
            lease: try Lease(Event.appID))
    }

    init(
        storage: any Storage, device: any Device, transport: any Transport, lease: Lease? = nil,
        now: @escaping @Sendable () -> Date = Date.init,
        jitter: @escaping @Sendable (TimeInterval) -> TimeInterval = { .random(in: 1...$0) }
    ) {
        self.storage = storage
        self.device = device
        self.transport = transport
        self.lease = lease
        self.now = now
        self.jitter = jitter
    }

    /// Call only upon an explicit opt-in. Consent is durable before dispatch starts.
    public func enable() async throws {
        try await activate(optIn: true)
    }

    /// Queue already-reached milestones atomically with a new opt-in. Ignored if already enabled.
    public func enable(alreadyReached events: [Event]) async throws {
        try await activate(optIn: true, alreadyReached: events)
    }

    /// Restore the persisted choice when the app enters the foreground.
    public func resume() async throws {
        try await activate(optIn: false)
    }

    private func activate(optIn: Bool, alreadyReached: [Event] = []) async throws {
        if state == nil, try storage.enabled() {
            guard let restored = try storage.load() else { throw ClientError.missingInstallation }
            if restored.optedInAt != nil {
                guard restored.endpoint == transport.endpoint else { throw ClientError.changedEndpoint }
                state = restored
            }
        }
        guard state != nil || optIn else { return }
        let existing = try pruneExisting(now: now())
        if optIn && existing?.enrollment == .closed { throw ClientError.collectionUnavailable }
        foreground = true
        try await prepare(alreadyReached: alreadyReached)
        // The verification wait also counts toward delivery deadlines.
        if existing != nil, foreground {
            let current = try pruneExisting(now: now())
            if optIn && current?.enrollment == .closed { throw ClientError.collectionUnavailable }
        }
        if optIn {
            guard case .eligible = distribution else { throw ClientError.distributionUnverified }
        }
    }

    // Only inspect loaded opt-ins here. Effective consent may already be nil at expiry.
    private func pruneActive(now: Date) throws -> Installation? {
        guard var value = state else { return nil }
        value.prune(now: now)
        // Only the worker that reserved the installation can complete attestation.
        if value.enrollment == .reserved && worker == nil { value.close() }
        try save(value)
        return value
    }

    private func pruneExisting(now: Date) throws -> Installation? {
        if let value = try pruneActive(now: now) { return value }
        // Only explicit opt-in can inspect a withdrawn or orphaned installation.
        guard let stored = try storage.load() else { return nil }
        guard stored.endpoint == transport.endpoint else { throw ClientError.changedEndpoint }
        var value = stored
        value.withdraw(now: now)
        if value != stored { try storage.save(value) }
        return value
    }

    private func persistOptIn(alreadyReached: [Event]) throws {
        let instant = now()
        var value =
            try pruneExisting(now: instant)
            ?? Installation(
                Event.self, endpoint: transport.endpoint, version: device.version, now: instant)
        guard value.enrollment != .closed else { throw ClientError.collectionUnavailable }
        value.optedInAt = instant
        value.enqueue(value.participation, now: instant)
        for event in alreadyReached { value.enqueue(event.eventKey, now: instant) }
        value.prune(now: instant)
        guard value.enrollment != .closed else { throw ClientError.collectionUnavailable }
        try storage.save(value)
        do {
            try storage.setEnabled(true)
        } catch {
            // Retire the durable queue even if the choice file remains unwritable.
            try? disable()
            throw error
        }
        state = value
    }

    /// Durable once this returns. If it throws, the choice could not be deleted; call it again.
    public func disable() throws {
        // Without state, suspending also cancels attestation.
        state = nil
        suspend()
        distribution = .unchecked(Retry())
        // Best effort, and a second revocation signal if the deletion fails.
        defer {
            if var value = try? storage.load() {
                value.withdraw(now: now())
                try? storage.save(value)
            }
        }
        try storage.setEnabled(false)
    }

    public func suspend() {
        foreground = false
        if case .checking(let task) = distribution {
            task.cancel()
            distribution = .unchecked(Retry())
        }
        timer?.cancel()
        // Interrupting key generation or attestation would lose the only key.
        if state?.enrollment == .reserved { return }
        worker?.cancel()
        worker = nil
    }

    /// Drops events while off. Never buffer an event from an unverified build.
    public func record(_ event: Event) throws {
        let instant = now()
        let active = try pruneActive(now: instant)
        if case .checking = distribution { throw ClientError.distributionUnverified }
        guard var value = active else { return }
        guard case .eligible = distribution else { throw ClientError.distributionUnverified }
        value.enqueue(event.eventKey, now: instant)
        try save(value)
        try start()
    }

    private func save(_ value: Installation) throws {
        guard state?.enrollment != .closed, value != state else { return }
        try storage.save(value)
        state = value
    }

    private func prepare(alreadyReached: [Event] = []) async throws {
        switch distribution {
        case .eligible: try start()
        case .ineligible: return
        case .checking(let task): try await task.value
        case .unchecked(let retry):
            let delay = retry.next.timeIntervalSince(now())
            if delay > 0 { return schedule(after: delay) }
            let task = Task { try await verify(retry, alreadyReached: alreadyReached) }
            distribution = .checking(task)
            try await task.value
        }
    }

    private func verify(_ retry: Retry, alreadyReached: [Event]) async throws {
        try Task.checkCancellation()
        let result = try? await device.eligible()
        // Suspension and withdrawal cancel this exact task, even across a new opt-in.
        try Task.checkCancellation()
        distribution = .unchecked(Retry())
        let active = try pruneActive(now: now())
        guard let eligible = result else {
            guard active != nil else { return }
            let delay = jitter(retry.ceiling)
            distribution = .unchecked(Retry(
                next: now().addingTimeInterval(delay), ceiling: min(300, retry.ceiling * 2)))
            schedule(after: delay)
            return
        }
        guard eligible else {
            distribution = .ineligible
            return
        }
        if active == nil { try persistOptIn(alreadyReached: alreadyReached) }
        distribution = .eligible
        try start()
    }

    private func schedule(after delay: TimeInterval) {
        timer?.cancel()
        timer = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            try? await self?.flush()
        }
    }

    private func start() throws {
        guard foreground, worker == nil, state != nil else { return }
        timer?.cancel()
        worker = Task {
            defer { if !Task.isCancelled { worker = nil } }
            try await drain()
        }
    }

    /// Wait for currently due work only. Backoff and consent still apply.
    public func flush() async throws {
        guard try pruneActive(now: now()) != nil, foreground else { return }
        try await prepare()
        try await worker?.value
    }

    private func drain() async throws {
        while true {
            try Task.checkCancellation()
            let instant = now()
            guard foreground, var current = try pruneActive(now: instant) else { return }
            guard let (key, date) = current.next else { return }
            guard let start = current.optedInAt, instant >= start else { return }
            if date > instant {
                schedule(after: date.timeIntervalSince(instant))
                return
            }
            switch current.enrollment {
            case .closed, .reserved: return
            case .fresh:
                try await challenge(current)
            case .retryApple(let key, let challenge, let ids):
                current.enrollment = .reserved
                try save(current)
                try await attest(key, challenge: challenge, ids: ids)
            case .recovering(let body):
                try await enroll(body)
            case .ready:
                try await submit(key, in: current)
            }
        }
    }

    private func post(_ route: Route, _ data: Data) async throws -> Response {
        let response: Response
        do {
            response = try await transport.post(route, body: data)
        } catch {
            response = Response(status: 503)
        }
        try Task.checkCancellation()
        return response
    }

    private func backOff(_ value: inout Installation, key: String, after response: Response) {
        guard var retry = value.pending[key] else { return }
        let instant = now()
        retry.next = instant.addingTimeInterval(
            max(jitter(retry.ceiling), response.minimumDelay(from: instant)))
        retry.ceiling = min(300, retry.ceiling * 2)
        value.pending[key] = retry
        value.prune(now: instant)
    }

    private func challenge(_ current: Installation) async throws {
        let request = Challenge(current)
        let body = try JSONEncoder().encode(request)
        guard body.count <= 8192 else { return try abandon() }
        let response = try await post(.challenge, body)
        guard var value = try pruneActive(now: now()), value.enrollment == .fresh else { return }
        guard response.status == 200,
            let token = try? JSONDecoder().decode(ChallengeResponse.self, from: response.body).challenge,
            token.isToken(maximum: 2048)
        else {
            // No key exists yet, so even a rejection is safe to retry.
            backOff(&value, key: value.participation, after: response)
            return try save(value)
        }
        value.enrollment = .reserved
        try save(value)
        let key = try? await device.generateKey()
        try Task.checkCancellation()
        guard try pruneActive(now: now())?.enrollment == .reserved else { return }
        guard let key, key.utf8.count == 44, Data(base64Encoded: key)?.count == 32 else {
            return try abandon()
        }
        try await attest(key, challenge: token, ids: request.eventIds)
    }

    private func abandon() throws {
        guard var value = state else { return }
        value.close()
        try save(value)
    }

    private func attest(_ key: String, challenge: String, ids: [String]) async throws {
        let evidence: Data
        do {
            evidence = try await device.attest(key: key, challenge: challenge)
        } catch {
            try Task.checkCancellation()
            guard var value = state, value.enrollment == .reserved else { return }
            guard (error as? DCError)?.code == .serverUnavailable else { return try abandon() }
            value.enrollment = .retryApple(key: key, challenge: challenge, ids: ids)
            backOff(&value, key: value.participation, after: Response(status: 503))
            return try save(value)
        }
        try Task.checkCancellation()
        guard var value = try pruneActive(now: now()), value.enrollment == .reserved else { return }
        guard (1...18_432).contains(evidence.count) else { return try abandon() }
        let request = Evidence(challenge: challenge, keyId: key, attestation: evidence, eventIds: ids)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let body = try encoder.encode(request)
        guard body.count <= 32_768 else { return try abandon() }
        value.enrollment = .recovering(body)
        value.pending[value.participation]?.next = .distantPast
        try save(value)
    }

    private func enroll(_ body: Data) async throws {
        let response = try await post(.enroll, body)
        guard var value = try pruneActive(now: now()), case .recovering = value.enrollment else { return }
        if response.retryable {
            backOff(&value, key: value.participation, after: response)
        } else if response.status == 200,
            let grants = try? JSONDecoder().decode(Grants.self, from: response.body),
            let tokens = grants.validated(for: value)
        {
            value.enrollment = .ready
            value.grants = tokens
            value.pending[value.participation]?.next = .distantPast
        } else {
            value.close()
        }
        try save(value)
    }

    private func submit(_ key: String, in current: Installation) async throws {
        guard let grant = current.grants[key] else { return try abandon() }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let body = try encoder.encode(["grant": grant])
        guard body.count <= 4096 else { return try abandon() }
        let response = try await post(.submit, body)
        guard var value = state, value.enrollment == .ready, value.pending[key] != nil else { return }
        if response.retryable {
            backOff(&value, key: key, after: response)
        } else {
            value.finish(key, accepted: response.status == 204)
        }
        try save(value)
    }
}
