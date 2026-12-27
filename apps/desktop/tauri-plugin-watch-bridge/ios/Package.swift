// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "tauri-plugin-watch-bridge",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "tauri-plugin-watch-bridge", type: .static, targets: ["WatchBridge"])
    ],
    dependencies: [
        .package(name: "Tauri", path: "../.tauri/tauri-api")
    ],
    targets: [
        .target(name: "WatchBridge", dependencies: [.byName(name: "Tauri")], path: "Sources/WatchBridge")
    ]
)
