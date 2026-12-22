/// A generated, finite set of events for one application.
public protocol AnalyticsEvent: Sendable {
    static var appID: String { get }
    static var planVersion: Int { get }
    static var planDigest: String { get }
    static var orderedKeys: [String] { get }
    static var participationKey: String { get }
    var eventKey: String { get }
}
