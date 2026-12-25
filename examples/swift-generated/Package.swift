// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ExampleConsumer",
    platforms: [.iOS(.v17), .macOS(.v14)],
    dependencies: [.package(name: "Worker", path: "../..")],
    targets: [
        .executableTarget(
            name: "ExampleConsumer",
            dependencies: [.product(name: "WorkerAnalytics", package: "Worker")],
            path: "Sources"
        )
    ]
)
