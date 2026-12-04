import Foundation

/// A variable wins over a value saved in `UserDefaults`, so the debug menu
/// saves values that last until it clears them. The cases come from the Junior
/// scheme (`scripts/generate-swift.sh`). The UI tests compile this file too, so
/// it imports only Foundation.
extension LaunchEnvironment {
  /// The `UserDefaults` key of the saved value. The remembered server keeps
  /// the key that earlier versions saved it under, so an upgrade keeps it.
  private var savedKey: String { self == .rememberedServer ? "serverURL" : rawValue }

  /// The variable, or else the saved value. Setting `nil` clears the saved
  /// value.
  public var value: String? {
    get { ProcessInfo.processInfo.environment[rawValue] ?? UserDefaults.standard.string(forKey: savedKey) }
    nonmutating set { UserDefaults.standard.set(newValue, forKey: savedKey) }
  }

  public var urlValue: URL? { value.flatMap(URL.init(string:)) }
}
