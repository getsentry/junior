import Foundation

/// Each launch argument is a flag: passed means on. The debug menu can save one
/// as on, under its name in `UserDefaults`. The cases come from the Junior
/// scheme (`scripts/generate-swift.sh`). The UI tests compile this file too, so
/// it imports only Foundation.
extension LaunchArgument {
  /// The flag to put in `launchArguments`.
  public var flag: String { "-\(rawValue)" }

  /// Passed at launch, or saved as on.
  public var isOn: Bool {
    get { ProcessInfo.processInfo.arguments.contains(flag) || UserDefaults.standard.bool(forKey: rawValue) }
    nonmutating set { UserDefaults.standard.set(newValue, forKey: rawValue) }
  }
}
