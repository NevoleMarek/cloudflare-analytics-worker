import Darwin
import Foundation

struct Response: Sendable {
    let status: Int
    var body = Data()
    var retryAfter: String?

    func minimumDelay(from now: Date) -> TimeInterval {
        guard let retryAfter else { return 0 }
        if retryAfter.utf8.allSatisfy({ (48...57).contains($0) }),
            let seconds = TimeInterval(retryAfter), seconds.isFinite
        {
            return seconds
        }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .gmt
        formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        guard let date = formatter.date(from: retryAfter), formatter.string(from: date) == retryAfter else {
            return 0
        }
        return max(0, date.timeIntervalSince(now))
    }

    var retryable: Bool { status == 429 || (500...599).contains(status) }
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

    private static func validHost(_ host: String) -> Bool {
        if host.hasPrefix("["), host.hasSuffix("]") {
            var address = in6_addr()
            return inet_pton(AF_INET6, String(host.dropFirst().dropLast()), &address) == 1
        }
        let name = host.hasSuffix(".") ? host.dropLast() : host[...]
        return name.utf8.count <= 253 && name.split(separator: ".", omittingEmptySubsequences: false)
            .allSatisfy { label in
                label.wholeMatch(of: #/[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?/#) != nil
            }
    }

    init(app: String, baseURL: URL, protocolClasses: [AnyClass]? = nil) throws {
        guard let parts = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
            baseURL.baseURL == nil, parts.scheme?.lowercased() == "https",
            let host = parts.percentEncodedHost, Self.validHost(host),
            let raw = parts.string, let range = parts.rangeOfHost,
            // Foundation also reports nil for an empty or overflowing port.
            parts.port != nil || !raw[range.upperBound...].hasPrefix(":"),
            parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
            parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
            (1...65535).contains(parts.port ?? 443)
        else { throw ClientError.invalidBaseURL }
        self.protocolClasses = protocolClasses
        endpoint = baseURL.appending(path: "v1/apps/\(app)/native/events/v2", directoryHint: .isDirectory)
    }

    func post(_ route: Route, body: Data) async throws -> Response {
        try Task.checkCancellation()
        let config = URLSessionConfiguration.ephemeral
        if let protocolClasses { config.protocolClasses = protocolClasses }
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 30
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
        request.httpBody = body
        let (bytes, result) = try await session.bytes(for: request, delegate: BlockRedirects())
        guard let http = result as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var response = Response(
            status: http.statusCode, retryAfter: http.value(forHTTPHeaderField: "Retry-After"))
        if http.statusCode == 200 {
            for try await byte in bytes {
                guard response.body.count < 300_000 else { return Response(status: 413) }
                response.body.append(byte)
            }
        }
        return response
    }
}
