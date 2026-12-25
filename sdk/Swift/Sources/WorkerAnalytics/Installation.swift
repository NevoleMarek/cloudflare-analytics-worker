import Foundation

public struct Consent: Sendable, Equatable {
    public let original: Date
    public let current: Date
}

struct Retry: Codable, Equatable {
    // Distribution checks have no deadline.
    var deliveryDeadline = Date.distantFuture
    var next = Date.distantPast
    var ceiling: TimeInterval = 2
}

enum Enrollment: Codable, Equatable {
    case fresh
    // A crash after reserving the only key must never cause another attestation.
    case reserved
    case retryApple(key: String, challenge: String, ids: [String])
    case recovering(Data)
    case ready
    case closed
}

struct Installation: Codable, Equatable {
    let endpoint: URL
    let original: Date
    // A second revocation signal if the separate choice file could not be deleted.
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
        guard enrollment != .closed, keys.contains(key), pending[key] == nil, !spent.contains(key)
        else { return }
        pending[key] = Retry(deliveryDeadline: now.addingTimeInterval(14 * 86400))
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
        // Unacknowledged participation is still pending, so this also closes the installation.
        for key in pending.keys { finish(key, accepted: false) }
        optedInAt = nil
    }

    mutating func prune(now: Date) {
        guard now < expires else { return close() }
        for (key, retry) in pending where max(now, retry.next) >= retry.deliveryDeadline {
            finish(key, accepted: false)
        }
    }

    var next: (key: String, date: Date)? {
        if !spent.contains(participation) {
            return pending[participation].map { (participation, $0.next) }
        }
        return keys.compactMap { key in pending[key].map { (key, $0.next) } }.min { $0.1 < $1.1 }
    }
}
