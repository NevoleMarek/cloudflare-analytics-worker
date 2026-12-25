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

struct Grants: Decodable {
    struct Entry: Decodable {
        let key: String
        let grant: String
    }
    let grants: [Entry]
}
