// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "FmgMakeSDK",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "FmgMakeSDK", targets: ["FmgMakeSDK"]),
    ],
    targets: [
        .target(name: "FmgMakeSDK", path: "Sources/FmgMakeSDK"),
    ]
)
