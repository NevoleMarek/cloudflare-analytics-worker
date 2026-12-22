// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Consumer",
    platforms: [.iOS(.v17), .macOS(.v14)],
    dependencies: [.package(name: "SDK", path: "../../../..")],
    targets: [
        .target(
            name: "Consumer",
            dependencies: [.product(name: "AnalyticsClient", package: "SDK")],
            path: "Sources"
        )
    ]
)
