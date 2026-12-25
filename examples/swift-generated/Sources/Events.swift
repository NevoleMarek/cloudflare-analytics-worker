// Generated from an event plan. Do not edit.

import WorkerAnalytics

public enum DemoEvent: WorkerAnalytics.AnalyticsEvent {
    public static let appID = "demo"
    public static let planVersion = 1
    public static let planDigest = "3c8865628e5c131c2a06527a99114b05b872671f57707a81a79fa80e11f672bb"
    public static let participationKey = "opened"
    public static let orderedKeys = [
        "opened",
        "saved_note",
    ]

    public enum SavedValue: String, Sendable {
        case note = "saved_note"
    }

    case opened
    case saved(SavedValue)

    public var eventKey: String {
        switch self {
        case .opened: "opened"
        case .saved(let value): value.rawValue
        }
    }
}
