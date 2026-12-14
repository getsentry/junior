import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// "Conversation details" (`ConversationDetails.tsx`): the summary, linked
/// work, and activity, in a sheet or in a panel beside a wide transcript.
struct ConversationDetailsSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  let state: ConversationState
  let close: () -> Void
  @State private var showsAllLinkedWork = false

  private var conversation: MCPConversation { state.conversation }

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text("Conversation details")
          .type(.lg, .semibold)
          .foregroundStyle(Tokens.text)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button(action: close) {
          Icon("x", size: 16).foregroundStyle(Tokens.textMuted).frame(width: 36, height: 36)
        }
        .buttonStyle(PressableStyle(radius: 6))
        .accessibilityLabel("Close conversation details")
      }
      .padding(.leading, 16)
      .padding(.trailing, 8)
      .padding(.vertical, 10)
      .hairline(.bottom, Tokens.borderSubtle)

      ScrollView {
        VStack(alignment: .leading, spacing: 8) {
          if let summary = conversation.summary {
            Text(summary)
              .type(.sm, lineHeight: 1.71)
              .foregroundStyle(Tokens.text)
              .padding(.bottom, 4)
          }
          if let linkedWork = state.linkedWork, !linkedWork.isEmpty {
            linkedWorkSection(linkedWork)
          }
          stats
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
      }
    }
    .background(Tokens.bgElevated)
  }

  /// Work that can need the reader leads, at most three rows. "All N" shows
  /// the rest, such as merged pull requests (`ConversationLinkedWork.tsx`).
  private func linkedWorkSection(_ links: [LinkedWork]) -> some View {
    let pending = links.filter(\.isPending)
    let ordered = pending + links.filter { !$0.isPending }
    let shown = showsAllLinkedWork ? ordered : Array(pending.prefix(3))
    return VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline) {
        Text("Linked work").type(.xs, .semibold).foregroundStyle(Tokens.text).accessibilityAddTraits(.isHeader)
        Spacer()
        if shown.count < ordered.count {
          Button {
            showsAllLinkedWork = true
          } label: {
            HStack(spacing: 2) {
              Text("All \(ordered.count)").monospacedDigit()
              Icon("chevron-right", size: 14)
            }
            .type(.xs)
            .foregroundStyle(Tokens.textMuted)
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Show all \(ordered.count) linked work items")
        }
      }
      if !shown.isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(shown) { link in linkedWorkRow(link) }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.top, 12)
    .hairline(.top, Tokens.borderSubtle)
  }

  private func linkedWorkRow(_ link: LinkedWork) -> some View {
    Button {
      window.openLink(link.url)
    } label: {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        PathIcon.octicon(link.iconName, size: 14)
          .foregroundStyle(Tokens.textMuted)
          .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
        Text(linkedWorkTitle(link))
          .type(.xs)
          .foregroundStyle(Tokens.text)
          .lineLimit(2)
          .multilineTextAlignment(.leading)
        Spacer(minLength: 0)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(
      [link.reference, link.displayTitle, link.statusLabel].compactMap { $0 }.joined(separator: ", "))
  }

  private func linkedWorkTitle(_ link: LinkedWork) -> AttributedString {
    guard let reference = link.reference else { return AttributedString(link.displayTitle) }
    var title = AttributedString(reference + " ")
    title.foregroundColor = Tokens.textMuted
    title.append(AttributedString(link.displayTitle))
    return title
  }

  private var stats: some View {
    section("Activity") {
      VStack(spacing: 8) {
        stat("Status", conversation.status.rawValue.capitalized)
        if let started = conversation.startedAt.date { stat("Started", app.clock.dateTimeWithZone(started)) }
        if let last = conversation.lastSeenAt.date { stat("Last activity", app.clock.relative(last)) }
        if let location = conversation.locationLabel {
          if let url = conversation.locationUrl {
            Button {
              window.openLink(url)
            } label: {
              stat("Location", location)
            }
            .buttonStyle(.plain)
          } else {
            stat("Location", location)
          }
        }
      }
    }
  }

  private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(title).type(.xs, .semibold).foregroundStyle(Tokens.text).accessibilityAddTraits(.isHeader)
      content()
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.top, 12)
    .hairline(.top, Tokens.borderSubtle)
  }

  private func stat(_ label: String, _ value: String) -> some View {
    HStack {
      Text(label).foregroundStyle(Tokens.textMuted)
      Spacer()
      Text(value).foregroundStyle(Tokens.text).monospacedDigit()
    }
    .type(.xs)
    .accessibilityElement(children: .combine)
  }
}
