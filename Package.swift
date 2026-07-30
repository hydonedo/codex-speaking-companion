// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "CodexSpeakingCompanion",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(
            name: "CodexSpeakingLiveShell",
            targets: ["CodexSpeakingLiveShell"]
        )
    ],
    targets: [
        .executableTarget(
            name: "CodexSpeakingLiveShell"
        )
    ]
)
