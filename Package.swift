// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "WorkerAnalytics",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "WorkerAnalytics", targets: ["WorkerAnalytics"])],
    targets: [
        .target(
            name: "WorkerAnalytics", path: "sdk/Swift/Sources/WorkerAnalytics",
            resources: [.process("PrivacyInfo.xcprivacy")]
        ),
        .testTarget(
            name: "WorkerAnalyticsTests", dependencies: ["WorkerAnalytics"],
            path: "sdk/Swift/Tests/WorkerAnalyticsTests"
        )
    ]
)
