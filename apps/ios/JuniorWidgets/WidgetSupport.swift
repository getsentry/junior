import JuniorKit
import SwiftUI
import WidgetKit

/// The brand colors (`brand/README.md`). Junior shows only on ink or cream.
enum Brand {
  static let ink = Color(red: 0x18 / 255, green: 0x10 / 255, blue: 0x24 / 255)
  static let cream = Color(red: 0xff / 255, green: 0xf7 / 255, blue: 0xdf / 255)
  static let yellow = Color(red: 0xfc / 255, green: 0xb8 / 255, blue: 0x18 / 255)
  static let pink = Color(red: 0xec / 255, green: 0x4c / 255, blue: 0x98 / 255)
}

/// A client with the app's sign-in, as the share extension makes, or nil
/// when nobody is signed in.
func widgetClient() -> JuniorClient? {
  let store = KeychainCredentialStore()
  guard let server = store.load()?.server else { return nil }
  return JuniorClient(server: server, store: store, transport: server.isDemo ? DemoServer().transport : nil)
}

/// How Junior looks. Only `steady` is approved brand art (the avatar crop).
/// The others are prototype art, generated from it, until design draws real
/// ones.
enum JuniorLook {
  case proud, steady, anxious, frazzled

  init(_ mood: InboxMood) {
    switch mood {
    case .clear: self = .proud
    case .steady: self = .steady
    case .antsy: self = .anxious
    case .frantic: self = .frazzled
    }
  }

  var asset: String {
    switch self {
    case .proud: "JuniorProud"
    case .steady: "JuniorCutout"
    case .anxious: "JuniorAnxious"
    case .frazzled: "JuniorFrazzled"
    }
  }
}

struct JuniorFace: View {
  let look: JuniorLook

  var body: some View {
    Image(look.asset).resizable().scaledToFit().accessibilityHidden(true)
  }
}

/// Why a widget has no data. The Lock Screen sizes show only the text.
struct Notice: View {
  @Environment(\.widgetFamily) private var family
  let text: String

  var body: some View {
    switch family {
    case .accessoryInline, .accessoryCircular, .accessoryRectangular:
      Text(text).font(.caption)
    default:
      VStack(alignment: .leading, spacing: 6) {
        JuniorFace(look: .steady).frame(width: 40, height: 40)
        Text(text).font(.caption.weight(.medium)).foregroundStyle(Brand.cream)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
  }
}
