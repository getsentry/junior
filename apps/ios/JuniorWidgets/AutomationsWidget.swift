import JuniorKit
import SwiftUI
import WidgetKit

/// The health of your Automations: how many need a look, with Junior proud
/// when none do. The medium size also lists the next scheduled runs, with
/// live countdowns. The Lock Screen sizes show no titles.
struct AutomationsWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(
      kind: "automations", intent: AutomationsWidgetIntent.self, provider: AutomationsTimeline()
    ) {
      AutomationsWidgetView(entry: $0)
    }
    .configurationDisplayName("Automations")
    .description("Which of your Automations need a look, and what runs next.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    .pushHandler(WidgetPushTokens.self)
  }
}

struct AutomationsWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: AutomationsEntry

  var body: some View {
    content
      .containerBackground(for: .widget) { Brand.ink }
      .widgetURL(AppLink.automations())
  }

  @ViewBuilder private var content: some View {
    switch (entry.content, family) {
    case (.glance(let glance), .accessoryInline):
      Label(glance.summary, systemImage: "clock.arrow.circlepath")
    case (.glance(let glance), .accessoryCircular):
      ZStack {
        AccessoryWidgetBackground()
        VStack(spacing: 0) {
          Image(systemName: glance.needsLook > 0 ? "exclamationmark.triangle" : "checkmark")
          Text("\(glance.needsLook)").font(.title3.weight(.bold))
        }
      }
    case (.glance(let glance), .accessoryRectangular):
      VStack(alignment: .leading) {
        Text(glance.summary).font(.headline)
        if let next = glance.upcoming.first {
          Text("Next run \(next.at, style: .relative)").font(.caption)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    case (.glance(let glance), .systemMedium):
      HStack(spacing: 16) {
        Health(glance: glance).frame(width: 120)
        UpNext(upcoming: glance.upcoming)
      }
    case (.glance(let glance), _):
      Health(glance: glance)
    case (.signedOut, _):
      Notice(text: "Sign in to Junior")
    case (.unreachable, _):
      Notice(text: "Can't reach Junior")
    }
  }
}

/// Junior, how many need a look, and the next run.
private struct Health: View {
  let glance: AutomationGlance

  private var look: JuniorLook {
    switch (glance.total, glance.needsLook) {
    case (0, _): .steady
    case (_, 0): .proud
    case (_, 1...2): .anxious
    default: .frazzled
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .top) {
        JuniorFace(look: look).frame(width: 56, height: 56)
        Spacer(minLength: 0)
        if glance.needsLook > 0 {
          Text("\(glance.needsLook)")
            .font(.system(size: 40, weight: .bold, design: .rounded))
            .foregroundStyle(glance.needsLook > 2 ? Brand.pink : Brand.yellow)
            .minimumScaleFactor(0.5)
        }
      }
      Spacer(minLength: 0)
      Text(glance.summary).font(.caption.weight(.medium)).foregroundStyle(Brand.cream).lineLimit(2)
      if let next = glance.upcoming.first {
        Text("Next \(next.at, style: .relative)").font(.caption2).foregroundStyle(Brand.cream.opacity(0.7))
          .lineLimit(1)
      }
    }
  }
}

/// The next scheduled runs. Their titles hide on a locked device.
private struct UpNext: View {
  let upcoming: [AutomationGlance.Upcoming]

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if upcoming.isEmpty {
        Text("No runs scheduled.").font(.caption).foregroundStyle(Brand.cream.opacity(0.7))
      }
      ForEach(upcoming) { run in
        Link(destination: AppLink.automations(run.id)) {
          VStack(alignment: .leading, spacing: 0) {
            Text(run.title)
              .font(.caption.weight(.medium))
              .foregroundStyle(Brand.cream)
              .lineLimit(1)
              .privacySensitive()
            Text(run.at, style: .relative).font(.caption2).foregroundStyle(Brand.cream.opacity(0.7))
          }
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

#Preview("Small", as: .systemSmall) {
  AutomationsWidget()
} timeline: {
  AutomationsEntry.sample
  AutomationsEntry(date: .now, content: .glance(AutomationGlance(total: 6, needsLook: 0, upcoming: [])))
  AutomationsEntry(date: .now, content: .glance(AutomationGlance(total: 6, needsLook: 4, upcoming: [])))
}

#Preview("Medium", as: .systemMedium) {
  AutomationsWidget()
} timeline: {
  AutomationsEntry.sample
}
