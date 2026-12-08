// swift-tools-version: 6.2
import PackageDescription

// Platform-independent Junior logic: the MCP client and OAuth, tool models,
// markdown parsing, display rules, and the built-in demo. Its tests run on
// macOS with `swift test`.
let package = Package(
  name: "JuniorKit",
  platforms: [.iOS(.v26), .macOS(.v15)],
  products: [
    .library(name: "JuniorKit", targets: ["JuniorKit"]),
    .library(name: "ChangelogFormat", targets: ["ChangelogFormat"]),
  ],
  targets: [
    .target(name: "JuniorKit", dependencies: ["ChangelogFormat"], resources: [.copy("Demo/demo-data.json")]),
    // The bundled changelog's format and parser. Foundation only, so
    // junior-changelog also builds on Linux.
    .target(name: "ChangelogFormat"),
    // The TestFlight lanes write the notes and the bundled changelog with it.
    .executableTarget(name: "junior-changelog", dependencies: ["ChangelogFormat"]),
    .testTarget(
      name: "JuniorKitTests", dependencies: ["JuniorKit", "ChangelogFormat", "junior-changelog"],
      resources: [.copy("Fixtures")]),
  ]
)
