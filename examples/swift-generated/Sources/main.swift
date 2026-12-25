import Foundation
import WorkerAnalytics

func noteDidSave(record: (DemoEvent) async throws -> Void) async rethrows {
    try await record(.saved(.note))
}

// Compiled to check the public API. Never run, because only App Store builds can collect.
func useClient(workerURL: URL) async throws {
    let client = try AnalyticsClient<DemoEvent>(baseURL: workerURL)
    try await client.resume()
    do {
        try await client.enable()
        // Alternative to the call above when the user has already reached events.
        try await client.enable(alreadyReached: [.saved(.note)])
    } catch ClientError.distributionUnverified {
        print("Try again later")
    }
    try await noteDidSave { try await client.record($0) }
    try await client.flush()
    if let consent: Consent = await client.consent { print(consent.original, consent.current) }
    await client.suspend()
    try await client.disable()
}

func runExample() async {
    var recordedKeys: [String] = []
    await noteDidSave { recordedKeys.append($0.eventKey) }
    precondition(recordedKeys == ["saved_note"])
    print(recordedKeys[0])
}

await runExample()
