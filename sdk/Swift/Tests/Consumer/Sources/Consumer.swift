import AnalyticsClient
import Foundation

// Synthetic generator output. The app supplies its own plan and digest.
enum LibraryEvent: String, AnalyticsEvent {
    case joined
    case savedBook = "saved_book"

    static let appID = "library"
    static let planVersion = 1
    static let planDigest = String(repeating: "a", count: 64)
    static let orderedKeys = ["joined", "saved_book"]
    static let participationKey = "joined"
    var eventKey: String { rawValue }
}

// Compiled as a downstream package without access to SDK internals. Never executed.
func checkClientAPI(origin: URL) async throws {
    let client = try AnalyticsClient<LibraryEvent>(baseURL: origin)
    try await client.resume()
    try await client.enable()
    try await client.record(.savedBook)
    try await client.flush()
    await client.suspend()
    try await client.disable()
}
