// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "TwoData",
    platforms: [.macOS(.v14), .iOS(.v17)],
    targets: [.target(name: "TwoData"), .testTarget(name: "TwoDataTests", dependencies: ["TwoData"])]
)
