// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TWOData",
    platforms: [.macOS(.v14), .iOS(.v17)],
    targets: [
        .target(name: "TWOData"),
        .testTarget(name: "TWODataTests", dependencies: ["TWOData"], path: "Tests")
    ]
)
