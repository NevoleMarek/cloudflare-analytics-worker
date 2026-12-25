import Foundation

struct Response: Sendable {
    let status: Int
    var body = Data()
    var retryAfter = 0

    // Only these are the Worker's verdict. Anything else, such as a Cloudflare limit page, can pass.
    var retryable: Bool { ![204, 400, 401, 409].contains(status) }
}

enum Route: String { case challenge, enroll, submit }

protocol Transport: Sendable {
    var endpoint: URL { get }
    func post(_ route: Route, body: Data) async throws -> Response
}

final class BlockRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? { nil }
}

struct NativeTransport: Transport {
    let endpoint: URL

    private let protocolClasses: [AnyClass]?

    init(app: String, baseURL: URL, protocolClasses: [AnyClass]? = nil) throws {
        guard let parts = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
            baseURL.baseURL == nil, parts.scheme?.lowercased() == "https",
            parts.host?.isEmpty == false, (1...65535).contains(parts.port ?? 443),
            parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
            parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/"
        else { throw ClientError.invalidBaseURL }
        self.protocolClasses = protocolClasses
        endpoint = baseURL.appending(path: "v1/apps/\(app)/native/events/v2", directoryHint: .isDirectory)
    }

    func post(_ route: Route, body data: Data) async throws -> Response {
        try Task.checkCancellation()
        // A new ephemeral session for each request shares no cookies, cache or credentials.
        let config = URLSessionConfiguration.ephemeral
        if let protocolClasses { config.protocolClasses = protocolClasses }
        config.timeoutIntervalForResource = 30
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let url = endpoint.appending(path: route.rawValue, directoryHint: .notDirectory)
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // The defaults reveal the app, its version, the system version and the user's languages.
        request.setValue("AnalyticsClient", forHTTPHeaderField: "User-Agent")
        request.setValue("*", forHTTPHeaderField: "Accept-Language")
        request.httpBody = data
        let (body, result) = try await session.data(for: request, delegate: BlockRedirects())
        guard let http = result as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        // An HTTP-date falls back to normal backoff.
        let retryAfter = http.value(forHTTPHeaderField: "Retry-After").flatMap { Int($0) } ?? 0
        return Response(status: http.statusCode, body: body, retryAfter: retryAfter)
    }
}
