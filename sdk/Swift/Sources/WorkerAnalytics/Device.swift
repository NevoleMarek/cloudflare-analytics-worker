import CryptoKit
import DeviceCheck
import Foundation
import StoreKit

protocol Device: Sendable {
    func eligible() async throws -> Bool
    func generateKey() async throws -> String
    func attest(key: String, challenge: String) async throws -> Data
    var version: String { get }
}

struct AppStoreDevice: Device {
    var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    }

    func eligible() async throws -> Bool {
        #if os(iOS) && !DEBUG && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
            guard DCAppAttestService.shared.isSupported,
                !ProcessInfo.processInfo.isiOSAppOnMac,
                case .verified(let transaction) = try await AppTransaction.shared,
                transaction.bundleID == Bundle.main.bundleIdentifier,
                transaction.environment == .production
            else { return false }
            return true
        #else
            return false
        #endif
    }

    func generateKey() async throws -> String {
        try Task.checkCancellation()
        return try await DCAppAttestService.shared.generateKey()
    }

    func attest(key: String, challenge: String) async throws -> Data {
        try Task.checkCancellation()
        let digest = Data(SHA256.hash(data: Data(challenge.utf8)))
        return try await DCAppAttestService.shared.attestKey(key, clientDataHash: digest)
    }
}
