import Foundation
import os

enum Choice: String, Codable {
    case off, enabled, withdrawing
}

protocol Storage: Sendable {
    func choice() throws -> Choice?
    func setChoice(_ value: Choice) throws
    func load() throws -> Installation?
    func save(_ value: Installation) throws
}

struct DeviceStorage: Storage {
    let app: String

    private var directory: URL {
        URL.applicationSupportDirectory.appending(path: "AnalyticsClient-\(app)", directoryHint: .isDirectory)
    }

    private func read<T: Decodable>(_ name: String) throws -> T? {
        do {
            return try JSONDecoder().decode(T.self, from: Data(contentsOf: directory.appending(path: name)))
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        }
    }

    private func write(_ value: some Encodable, to name: String) throws {
        var folder = directory
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete]
        )
        var resources = URLResourceValues()
        resources.isExcludedFromBackup = true
        try folder.setResourceValues(resources)
        try JSONEncoder().encode(value).write(
            to: folder.appending(path: name), options: [.atomic, .completeFileProtection]
        )
    }

    func choice() throws -> Choice? { try read("consent") }
    func setChoice(_ value: Choice) throws { try write(value, to: "consent") }
    func load() throws -> Installation? { try read("installation") }
    func save(_ value: Installation) throws { try write(value, to: "installation") }
}

// Hold the lease across awaited operations so a second client cannot race enrollment.
final class Lease: Sendable {
    private static let apps = OSAllocatedUnfairLock(initialState: Set<String>())
    private let app: String

    init(_ app: String) throws {
        guard Self.apps.withLock({ $0.insert(app).inserted }) else { throw ClientError.alreadyInUse }
        self.app = app
    }

    deinit {
        _ = Self.apps.withLock { $0.remove(app) }
    }
}
