// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "AnalyticsClient",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "AnalyticsClient", targets: ["AnalyticsClient"])],
    targets: [
        .target(
            name: "AnalyticsClient", path: "sdk/Swift/Sources/AnalyticsClient",
            resources: [.process("PrivacyInfo.xcprivacy")]
        ),
        .testTarget(
            name: "AnalyticsClientTests", dependencies: ["AnalyticsClient"],
            path: "sdk/Swift/Tests/AnalyticsClientTests"
        )
    ]
)
