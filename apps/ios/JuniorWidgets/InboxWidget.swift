import JuniorKit
import SwiftUI
import WidgetKit

/// The Inbox count with Junior, who gets more anxious as items pile up
/// (`InboxMood`). The medium size also lists the newest items that wait on
/// you. The Lock Screen sizes show only the count.
struct InboxWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "inbox", intent: InboxWidgetIntent.self, provider: InboxTimeline()) {
      InboxWidgetView(entry: $0)
    }
    .configurationDisplayName("Inbox")
    .description("What needs you, and how Junior feels about it.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
  }
}

/// The brand colors (`brand/README.md`). Junior shows only on ink or cream.
private enum Brand {
  static let ink = Color(red: 0x18 / 255, green: 0x10 / 255, blue: 0x24 / 255)
  static let cream = Color(red: 0xff / 255, green: 0xf7 / 255, blue: 0xdf / 255)
  static let yellow = Color(red: 0xfc / 255, green: 0xb8 / 255, blue: 0x18 / 255)
  static let pink = Color(red: 0xec / 255, green: 0x4c / 255, blue: 0x98 / 255)
}

extension InboxMood {
  fileprivate var tint: Color {
    switch self {
    case .clear, .steady: Brand.cream
    case .antsy: Brand.yellow
    case .frantic: Brand.pink
    }
  }
}

struct InboxWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: InboxEntry

  var body: some View {
    content
      .containerBackground(for: .widget) { Brand.ink }
      .widgetURL(AppLink.inbox())
  }

  @ViewBuilder private var content: some View {
    switch (entry.content, family) {
    case (.inbox(let count, _), .accessoryInline):
      Label(InboxMood.needsYou(count), systemImage: "tray")
    case (.inbox(let count, _), .accessoryCircular):
      ZStack {
        AccessoryWidgetBackground()
        VStack(spacing: 0) {
          Image(systemName: count > 0 ? "tray.full" : "tray")
          Text("\(count)").font(.title3.weight(.bold))
        }
      }
    case (.inbox(let count, _), .accessoryRectangular):
      VStack(alignment: .leading) {
        Text(InboxMood.needsYou(count)).font(.headline)
        Text(InboxMood(needsYou: count).line).font(.caption)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    case (.inbox(let count, let waiting), .systemMedium):
      HStack(spacing: 16) {
        Summary(count: count).frame(width: 120)
        WaitingList(count: count, waiting: waiting)
      }
    case (.inbox(let count, _), _):
      Summary(count: count)
    case (.signedOut, _):
      Notice(text: "Sign in to Junior")
    case (.unreachable, _):
      Notice(text: "Can't reach Junior")
    }
  }
}

/// Junior, the count, and the mood's line.
private struct Summary: View {
  let count: Int

  var body: some View {
    let mood = InboxMood(needsYou: count)
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .top) {
        JuniorFace(mood: mood).frame(width: 56, height: 56)
        Spacer(minLength: 0)
        Text("\(count)")
          .font(.system(size: 40, weight: .bold, design: .rounded))
          .foregroundStyle(mood.tint)
          .minimumScaleFactor(0.5)
          .contentTransition(.numericText(value: Double(count)))
      }
      Spacer(minLength: 0)
      Text(mood.line)
        .font(.caption.weight(.medium))
        .foregroundStyle(Brand.cream)
        .lineLimit(2)
    }
  }
}

/// The approved Junior crops: the Done reaction when the Inbox is clear, the
/// avatar otherwise. Junior's art stays as it is; the tilt and the marks
/// beside it show the mood.
private struct JuniorFace: View {
  let mood: InboxMood

  var body: some View {
    Image(mood == .clear ? "JuniorDone" : "JuniorCutout")
      .resizable()
      .scaledToFit()
      .rotationEffect(.degrees(tilt))
      .overlay(alignment: .topTrailing) { mark }
      .accessibilityHidden(true)
  }

  private var tilt: Double {
    switch mood {
    case .clear, .steady: 0
    case .antsy: -4
    case .frantic: -10
    }
  }

  @ViewBuilder private var mark: some View {
    switch mood {
    case .antsy:
      Image(systemName: "drop.fill").font(.caption).foregroundStyle(Brand.cream).offset(x: 4, y: 2)
    case .frantic:
      Image(systemName: "exclamationmark.2").font(.headline.weight(.black)).foregroundStyle(Brand.pink)
        .offset(x: 6, y: -4)
    case .clear, .steady:
      EmptyView()
    }
  }
}

/// The newest items that wait on you. Their titles hide on a locked device.
private struct WaitingList: View {
  let count: Int
  let waiting: [InboxEntry.Waiting]

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if count == 0 {
        Text("Nothing needs you.").font(.caption).foregroundStyle(Brand.cream.opacity(0.7))
      }
      ForEach(waiting) { item in
        Link(destination: AppLink.inbox(item: item.id)) {
          Text(item.title)
            .font(.caption.weight(.medium))
            .foregroundStyle(Brand.cream)
            .lineLimit(2)
            .privacySensitive()
        }
      }
      if count > waiting.count, !waiting.isEmpty {
        Text("+\(count - waiting.count) more").font(.caption2).foregroundStyle(Brand.cream.opacity(0.7))
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// Why there is no count. The Lock Screen sizes show only the text.
private struct Notice: View {
  @Environment(\.widgetFamily) private var family
  let text: String

  var body: some View {
    switch family {
    case .accessoryInline, .accessoryCircular, .accessoryRectangular:
      Text(text).font(.caption)
    default:
      VStack(alignment: .leading, spacing: 6) {
        Image("JuniorCutout").resizable().scaledToFit().frame(width: 40, height: 40).accessibilityHidden(true)
        Text(text).font(.caption.weight(.medium)).foregroundStyle(Brand.cream)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
  }
}

#Preview("Small", as: .systemSmall) {
  InboxWidget()
} timeline: {
  InboxEntry(date: .now, content: .inbox(count: 0, waiting: []))
  InboxEntry(date: .now, content: .inbox(count: 2, waiting: []))
  InboxEntry(date: .now, content: .inbox(count: 6, waiting: []))
  InboxEntry(date: .now, content: .inbox(count: 14, waiting: []))
}

#Preview("Medium", as: .systemMedium) {
  InboxWidget()
} timeline: {
  InboxEntry.sample
}
