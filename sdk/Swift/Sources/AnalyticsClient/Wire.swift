import Foundation

struct Challenge: Encodable {
    let environment = "production"
    let platform = "ios"
    let appVersion: String
    let participationWeek: String
    let planVersion: Int
    let planDigest: String
    let eventIds: [String]

    init(_ state: Installation) {
        appVersion = state.version
        participationWeek = state.week
        planVersion = state.planVersion
        planDigest = state.digest
        eventIds = state.keys.map { _ in UUID().uuidString.lowercased() }
    }
}

struct ChallengeResponse: Decodable { let challenge: String }

struct Evidence: Encodable {
    let challenge: String
    let keyId: String
    let attestation: Data
    let eventIds: [String]
}

extension String {
    func isToken(maximum: Int) -> Bool {
        (1...maximum).contains(utf8.count) && utf8.allSatisfy { (33...126).contains($0) }
    }
}

struct Grants: Decodable {
    struct Entry: Decodable {
        let key: String
        let grant: String
    }
    let grants: [Entry]
    let expiresAt: Int64

    func validated(for state: Installation) -> [String: String]? {
        guard expiresAt == Int64(state.expires.timeIntervalSince1970),
            grants.count == state.keys.count,
            Set(grants.map(\.key)) == Set(state.keys),
            Set(grants.map(\.grant)).count == grants.count,
            grants.allSatisfy({ $0.grant.isToken(maximum: 2048) })
        else { return nil }
        return Dictionary(
            uniqueKeysWithValues: grants.filter { !state.spent.contains($0.key) }.map { ($0.key, $0.grant) })
    }
}
