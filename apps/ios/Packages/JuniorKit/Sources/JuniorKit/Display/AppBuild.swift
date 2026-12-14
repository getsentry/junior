import Foundation

/// This build of the app, from the keys in `Junior/Info.plist`.
/// TestFlight builds get the channel and the commit from `fastlane/Fastfile`.
/// Local builds have no channel, and a build script writes the commit, with
/// `-dirty` when the working tree has changes.
public struct AppBuild: Equatable, Sendable {
  public let version: String
  public let build: String
  /// `beta`, or `rc` for a build of a release tag; `nil` for a local build.
  public let channel: String?
  /// The short git commit.
  public let commit: String?

  public init(info: [String: Any]) {
    func value(_ key: String) -> String? { (info[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
    version = value("CFBundleShortVersionString") ?? "?"
    build = value("CFBundleVersion") ?? "?"
    channel = value("JuniorChannel")
    commit = value("JuniorCommit")
  }

  /// The build of the running app.
  public static var current: AppBuild { AppBuild(info: Bundle.main.infoDictionary ?? [:]) }

  /// `0.313.0 build 42 · abc1234` for a TestFlight build, or
  /// `0.313.0 dev · abc1234-dirty` for a local build.
  public var label: String {
    let kind = channel == nil ? "dev" : "build \(build)"
    return ["\(version) \(kind)", commit].compactMap { $0 }.joined(separator: " · ")
  }

  /// The version that What's New compares. A beta's has the commit, so a beta
  /// of the same version still shows its Upcoming entries once. A local
  /// build's does not, or each commit would show them again.
  public var changelogVersion: String {
    guard channel != nil, let commit else { return version }
    return "\(version)+\(commit)"
  }
}
