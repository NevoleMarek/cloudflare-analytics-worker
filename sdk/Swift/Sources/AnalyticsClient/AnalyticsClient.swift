import DeviceCheck
import Foundation

public enum ClientError: Error {
    case changedEndpoint, invalidBaseURL, alreadyInUse, invalidPlan, invalidVersion, invalidDate,
        missingInstallation, distributionUnverified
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
    private var withdrawalRequested = false
    public var consent: Consent? { state?.consent }

    public init(baseURL: URL) throws {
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
        self.init(
            storage: DeviceStorage(app: Event.appID), device: AppStoreDevice(),
            transport: try NativeTransport(app: Event.appID, baseURL: baseURL), lease: try Lease(Event.appID))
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

    /// Restore the persisted choice when the app enters the foreground.
    public func resume() async throws {
        try await activate(optIn: false)
    }

    private func activate(optIn: Bool) async throws {
        if withdrawalRequested { try disable() }
        if state == nil {
            let choice = try storage.choice()
            if choice == .withdrawing { try clearPending() }
            if choice == .enabled {
                guard let restored = try storage.load() else { throw ClientError.missingInstallation }
                if restored.optedInAt != nil {
                    guard restored.endpoint == transport.endpoint else { throw ClientError.changedEndpoint }
                    state = restored
                } else {
                    try storage.setChoice(.off)
                }
            }
        }
        guard state != nil || optIn else { return }
        foreground = true
        try await prepare()
        if optIn {
            guard case .eligible = distribution else { throw ClientError.distributionUnverified }
        }
    }

    private func persistOptIn() throws {
        let instant = now()
        var value =
            try storage.load()
            ?? Installation(
                Event.self, endpoint: transport.endpoint, version: device.version, now: instant)
        guard value.endpoint == transport.endpoint else { throw ClientError.changedEndpoint }
        // An absent choice can leave an orphaned queue from a prior opt-in.
        value.withdraw(now: instant)
        value.optedInAt = instant
        value.enqueue(value.participation)
        value.prune(now: instant)
        try storage.save(value)
        try storage.setChoice(.enabled)
        state = value
    }

    /// Cancel pending work before persisting revocation. If persistence fails, retry before resuming.
    public func disable() throws {
        suspend()
        state = nil
        distribution = .unchecked(Retry())
        withdrawalRequested = true
        // A failed opt-in can leave a queue even when the choice is still off.
        // Revoke in the installation even if writing the marker fails.
        try? storage.setChoice(.withdrawing)
        try clearPending()
        withdrawalRequested = false
    }

    private func clearPending() throws {
        if var value = try storage.load() {
            value.withdraw(now: now())
            try storage.save(value)
        }
        try storage.setChoice(.off)
    }

    public func suspend() {
        foreground = false
        if case .checking(let task) = distribution {
            task.cancel()
            distribution = .unchecked(Retry())
        }
        timer?.cancel()
        worker?.cancel()
        worker = nil
    }

    /// Drops events while off. Never buffer an event from an unverified build.
    public func record(_ event: Event) throws {
        if case .checking = distribution { throw ClientError.distributionUnverified }
        guard var value = state else { return }
        guard case .eligible = distribution else { throw ClientError.distributionUnverified }
        value.prune(now: now())
        value.enqueue(event.eventKey)
        try save(value)
        start()
    }

    private func save(_ value: Installation) throws {
        guard value != state else { return }
        try storage.save(value)
        state = value
    }

    private func prepare() async throws {
        switch distribution {
        case .eligible: start()
        case .ineligible: return
        case .checking(let task): try await task.value
        case .unchecked(let retry):
            let delay = retry.next.timeIntervalSince(now())
            if delay > 0 { return schedule(after: delay) }
            let task = Task { try await verify(retry) }
            distribution = .checking(task)
            try await task.value
        }
    }

    private func verify(_ retry: Retry) async throws {
        try Task.checkCancellation()
        let eligible: Bool
        do {
            eligible = try await device.eligible()
        } catch {
            try Task.checkCancellation()
            guard state != nil else {
                distribution = .unchecked(Retry())
                return
            }
            let delay = jitter(retry.ceiling)
            distribution = .unchecked(Retry(
                next: now().addingTimeInterval(delay), ceiling: min(300, retry.ceiling * 2)))
            schedule(after: delay)
            return
        }
        // Suspension and withdrawal cancel this exact task, even across a new opt-in.
        try Task.checkCancellation()
        guard eligible else {
            distribution = .ineligible
            return
        }
        distribution = .unchecked(Retry())
        if state == nil { try persistOptIn() }
        distribution = .eligible
        start()
    }

    private func schedule(after delay: TimeInterval) {
        timer?.cancel()
        timer = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            try? await self?.flush()
        }
    }

    private func start() {
        guard foreground, worker == nil, state != nil else { return }
        timer?.cancel()
        worker = Task {
            defer { if !Task.isCancelled { worker = nil } }
            try await drain()
        }
    }

    /// Wait for currently due work only. Backoff and consent still apply.
    public func flush() async throws {
        guard foreground, state != nil else { return }
        try await prepare()
        try await worker?.value
    }

    private func drain() async throws {
        try Task.checkCancellation()
        guard var value = state else { return }
        value.prune(now: now())
        if case .reserved = value.enrollment { value.close() }
        try save(value)
        while true {
            try Task.checkCancellation()
            guard var current = state else { return }
            let instant = now()
            current.prune(now: instant)
            try save(current)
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
            case .retryApple(let key, let challenge, let ids, let until):
                current.enrollment = .reserved
                try save(current)
                try await attest(key, challenge: challenge, ids: ids, until: until)
            case .recovering(let body, let until):
                try await enroll(body, until: until)
            case .ready:
                try await submit(key, in: current)
            }
        }
    }

    private func post(_ route: Route, _ data: Data) async throws -> Response {
        try Task.checkCancellation()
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
        let until = now().addingTimeInterval(300)
        let body = try JSONEncoder().encode(request)
        guard body.count <= 8192 else { return try abandon() }
        let response = try await post(.challenge, body)
        guard var value = state else { return }
        if response.retryable {
            backOff(&value, key: value.participation, after: response)
            return try save(value)
        }
        guard response.status == 200,
            let token = try? JSONDecoder().decode(ChallengeResponse.self, from: response.body).challenge,
            token.isToken(maximum: 2048), now() < min(until, value.expires)
        else {
            value.close()
            return try save(value)
        }
        value.enrollment = .reserved
        try save(value)
        let key = try? await device.generateKey()
        try Task.checkCancellation()
        guard let key, key.utf8.count == 44, Data(base64Encoded: key)?.count == 32 else {
            return try abandon()
        }
        try await attest(key, challenge: token, ids: request.eventIds, until: until)
    }

    private func abandon() throws {
        guard var value = state else { return }
        value.close()
        try save(value)
    }

    private func attest(_ key: String, challenge: String, ids: [String], until: Date) async throws {
        guard let expires = state?.expires, now() < min(until, expires) else { return try abandon() }
        let evidence: Data
        do {
            evidence = try await device.attest(key: key, challenge: challenge)
        } catch {
            try Task.checkCancellation()
            guard var value = state, (error as? DCError)?.code == .serverUnavailable else {
                return try abandon()
            }
            value.enrollment = .retryApple(key: key, challenge: challenge, ids: ids, until: until)
            backOff(&value, key: value.participation, after: Response(status: 503))
            return try save(value)
        }
        try Task.checkCancellation()
        guard var value = state, now() < min(until, expires),
            (1...18_432).contains(evidence.count)
        else { return try abandon() }
        let request = Evidence(challenge: challenge, keyId: key, attestation: evidence, eventIds: ids)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let body = try encoder.encode(request)
        guard body.count <= 32_768 else { return try abandon() }
        value.enrollment = .recovering(body, until: until)
        value.pending[value.participation] = Retry()
        try save(value)
    }

    private func enroll(_ body: Data, until: Date) async throws {
        guard now() < until else { return try abandon() }
        let response = try await post(.enroll, body)
        guard var value = state else { return }
        if response.retryable {
            backOff(&value, key: value.participation, after: response)
        } else if response.status == 200,
            let grants = try? JSONDecoder().decode(Grants.self, from: response.body),
            let tokens = grants.validated(for: value)
        {
            value.enrollment = .ready
            value.grants = tokens
            value.pending[value.participation] = Retry()
        } else {
            value.close()
        }
        try save(value)
    }

    private func submit(_ key: String, in current: Installation) async throws {
        guard let grant = current.grants[key], var retry = current.pending[key] else {
            return try abandon()
        }
        if retry.deadline == nil {
            retry.deadline = min(now().addingTimeInterval(14 * 86400), current.expires)
            var value = current
            value.pending[key] = retry
            try save(value)
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let body = try encoder.encode(["grant": grant])
        guard body.count <= 4096 else { return try abandon() }
        let response = try await post(.submit, body)
        guard var value = state else { return }
        if response.retryable {
            backOff(&value, key: key, after: response)
        } else {
            value.finish(key, accepted: response.status == 204)
        }
        try save(value)
    }
}
