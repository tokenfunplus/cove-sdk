// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "CoveSDK",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "CoveSDK", targets: ["CoveSDK"]),
        .executable(name: "LocalDraft", targets: ["LocalDraft"]),
    ],
    targets: [
        .target(name: "CoveHTTP", linkerSettings: [.linkedLibrary("curl")]),
        .target(name: "CoveSDK", dependencies: ["CoveHTTP"]),
        .executableTarget(name: "LocalDraft", dependencies: ["CoveSDK"], path: "examples/swift/LocalDraft"),
        .testTarget(name: "CoveSDKTests", dependencies: ["CoveSDK", "LocalDraft"]),
    ]
)
