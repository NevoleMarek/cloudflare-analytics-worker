import Foundation

public struct Consent: Codable, Sendable, Equatable {
    public let original: Date
    public let current: Date
}

struct Retry: Codable, Equatable {
    // Nil for distribution checks and legacy queues without a known enqueue time.
    var deliveryDeadline: Date?
    var next = Date.distantPast
    var ceiling: TimeInterval = 2
}

enum Enrollment: Codable, Equatable {
    case fresh
    // A crash after reserving the only key must never cause another attestation.
    case reserved
    case retryApple(key: String, challenge: String, ids: [String], until: Date)
    case recovering(Data, until: Date)
    case ready
    case closed
}

struct Installation: Codable, Equatable {
    // Earlier withdrawals erased the queue without retiring every grant.
    let retentionVersion: Int?
    let endpoint: URL
    let original: Date
    // A second revocation signal if the separate choice file could not be updated.
    var optedInAt: Date?
    var consent: Consent? { optedInAt.map { Consent(original: original, current: $0) } }
    let week: String
    let version: String
    let expires: Date
    let planVersion: Int
    let digest: String
    let keys: [String]
    let participation: String

    var enrollment = Enrollment.fresh
    var grants: [String: String] = [:]
    var pending: [String: Retry] = [:]
    var spent: Set<String> = []

    init<Event: AnalyticsEvent>(_ type: Event.Type, endpoint: URL, version: String, now: Date) throws {
        guard version.wholeMatch(of: #/[0-9]{1,5}(\.[0-9]{1,5}){2}/#) != nil else {
            throw ClientError.invalidVersion
        }
        retentionVersion = 1
        self.endpoint = endpoint
        original = now
        self.version = version
        var utc = Calendar(identifier: .iso8601)
        utc.timeZone = .gmt
        guard let interval = utc.dateInterval(of: .weekOfYear, for: now),
            let expiry = utc.date(byAdding: .year, value: 1, to: interval.end)
        else {
            throw ClientError.invalidDate
        }
        week = String(
            format: "%04d-W%02d", utc.component(.yearForWeekOfYear, from: now),
            utc.component(.weekOfYear, from: now))
        expires = expiry
        planVersion = Event.planVersion
        digest = Event.planDigest
        keys = Event.orderedKeys
        participation = Event.participationKey
    }

    mutating func enqueue(_ key: String, now: Date) {
        guard keys.contains(key), pending[key] == nil, !spent.contains(key) else { return }
        if case .closed = enrollment { return }
        let anchor = key == participation ? original : now
        let end = min(expires, anchor.addingTimeInterval(14 * 86400))
        guard now < end else { return finish(key, accepted: false) }
        pending[key] = Retry(deliveryDeadline: end)
    }

    mutating func close() {
        enrollment = .closed
        grants.removeAll()
        pending.removeAll()
    }

    mutating func finish(_ key: String, accepted: Bool) {
        pending[key] = nil
        grants[key] = nil
        spent.insert(key)
        if key == participation && !accepted { close() }
    }

    mutating func withdraw(now: Date) {
        prune(now: now)
        // Even an unsent report must not get a fresh delivery window on reactivation.
        for key in pending.keys { finish(key, accepted: false) }
        switch enrollment {
        case .reserved, .retryApple, .recovering: close()
        case .ready where !spent.contains(participation): close()
        case .fresh, .closed, .ready: break
        }
        optedInAt = nil
    }

    mutating func prune(now: Date) {
        guard retentionVersion == 1, now < expires else { return close() }
        switch enrollment {
        case .recovering(_, let until), .retryApple(_, _, _, let until):
            if max(now, pending[participation]?.next ?? now) >= until { close() }
        default: break
        }
        for (key, retry) in pending {
            guard let end = retry.deliveryDeadline, max(now, retry.next) < min(expires, end) else {
                finish(key, accepted: false)
                continue
            }
        }
    }

    var next: (key: String, date: Date)? {
        if !spent.contains(participation) {
            return pending[participation].map { (participation, $0.next) }
        }
        return keys.compactMap { key in pending[key].map { (key, $0.next) } }.min { $0.1 < $1.1 }
    }
}
