// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "DesktopConformance",
    platforms: [.macOS(.v13)],
    dependencies: [.package(name: "CoveSDK", path: "../..")],
    targets: [.executableTarget(name: "SwiftClient", dependencies: [.product(name: "CoveSDK", package: "CoveSDK")])]
)
