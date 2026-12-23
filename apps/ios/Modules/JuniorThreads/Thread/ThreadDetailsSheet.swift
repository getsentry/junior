import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// "Thread details" (`ThreadDetails.tsx`): the summary, linked
/// work, and activity, in a sheet or in a panel beside a wide transcript.
struct ThreadDetailsSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  let state: ThreadState
  let close: () -> Void
  @State private var showsAllLinkedWork = false
  @State private var liveActivity: ThreadLiveActivityChoice?
  @State private var savingLiveActivity = false
  @State private var liveActivityError: String?

  private var thread: MCPThread { state.thread }

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text("Thread details")
          .type(.lg, .semibold)
          .foregroundStyle(Tokens.text)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button(action: close) {
          Icon("x", size: 16).foregroundStyle(Tokens.textMuted).frame(width: 36, height: 36)
        }
        .buttonStyle(PressableStyle(radius: 6))
        .accessibilityLabel("Close thread details")
      }
      .padding(.leading, 16)
      .padding(.trailing, 8)
      .padding(.vertical, 10)
      .hairline(.bottom, Tokens.borderSubtle)

      ScrollView {
        VStack(alignment: .leading, spacing: 8) {
          if let summary = thread.summary {
            Text(summary)
              .type(.sm, lineHeight: 1.71)
              .foregroundStyle(Tokens.text)
              .padding(.bottom, 4)
          }
          if let linkedWork = state.linkedWork, !linkedWork.isEmpty {
            linkedWorkSection(linkedWork)
          }
          stats
          liveActivitySection
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
      }
    }
    .background(Tokens.bgElevated)
  }

  /// Work that can need the reader leads, at most three rows. "All N" shows
  /// the rest, such as merged pull requests (`ThreadLinkedWork.tsx`).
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
        stat("Status", thread.status.rawValue.capitalized)
        if let started = thread.startedAt.date { stat("Started", app.clock.dateTimeWithZone(started)) }
        if let last = thread.lastSeenAt.date { stat("Last activity", app.clock.relative(last)) }
        if let location = thread.locationLabel {
          if let url = thread.locationUrl {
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

  /// A pinned Thread that Settings shows stays on while it is pinned. The
  /// web dashboard sets the same choice.
  private var liveActivitySection: some View {
    section("Live Activity") {
      VStack(alignment: .leading, spacing: 4) {
        Toggle(
          isOn: Binding(
            get: { liveActivity.map { $0.enabled || $0.pinned } ?? false },
            set: { enabled in Task { await setLiveActivity(enabled) } })
        ) {
          Text("Show in a Live Activity").type(.xs).foregroundStyle(Tokens.text)
        }
        .disabled(liveActivity == nil || liveActivity?.pinned == true || savingLiveActivity)
        if liveActivity?.pinned == true {
          Text("Settings shows pinned threads.").type(.xs).foregroundStyle(Tokens.textMuted)
        }
        if let liveActivityError {
          Text(liveActivityError).type(.xs).foregroundStyle(Tokens.textMuted)
        }
      }
    }
    .task(id: thread.threadId) {
      liveActivity = try? await app.threadLiveActivity(thread.threadId)
    }
  }

  private func setLiveActivity(_ enabled: Bool) async {
    savingLiveActivity = true
    defer { savingLiveActivity = false }
    do {
      liveActivity = try await app.setThreadLiveActivity(thread.threadId, enabled: enabled)
      liveActivityError = nil
    } catch {
      liveActivityError = "Could not save. Try again."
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
