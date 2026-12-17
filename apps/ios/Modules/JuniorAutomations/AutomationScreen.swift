import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Route `/automations/:id` (`AutomationPage.tsx`) through `getAutomation`:
/// status, trigger, task, and recent runs. Pausing and editing happen on
/// the web; the public API reads Automations only.
public struct AutomationScreen: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @Environment(\.backInHeader) private var backInHeader
  public let automationId: AutomationID

  public init(automationId: AutomationID) {
    self.automationId = automationId
  }
  @State private var detail: (automation: Automation, runs: [AutomationRun])?
  @State private var error: JuniorAPIError?

  public var body: some View {
    VStack(spacing: 0) {
      // It names where Back goes, so it shows only with the Back.
      if backInHeader { AppHeader(title: "Automations", leading: .back) }
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if let detail {
            overview(detail.automation)
            runs(detail.runs)
          } else if let error {
            EmptyBox(text: error.localizedDescription) { Task { await load() } }
          } else {
            VStack(alignment: .leading, spacing: 12) {
              Skeleton(width: 260, height: 30)
              Skeleton(width: 220, height: 14)
              Skeleton(height: 180, radius: 8)
            }
          }
        }
        .padding(16)
        .readableWidth()
      }
      .refreshable { await load() }
    }
    .background(Tokens.bg)
    .task { await load() }
  }

  private func load() async {
    do {
      let id: [String: JSONValue] = ["id": .string(automationId.rawValue)]
      let automation = try await app.call(.getAutomation, id, as: Automation.self)
      let runs = try await app.call(.listAutomationExecutions, id, as: AutomationRunList.self).executions
      detail = (automation, Array(runs.prefix(Self.recentRunLimit)))
      error = nil
    } catch let failure as JuniorAPIError {
      if detail == nil { error = failure }
    } catch {}
  }

  /// The newest runs that the page lists.
  private static let recentRunLimit = 10

  private func overview(_ automation: Automation) -> some View {
    VStack(alignment: .leading, spacing: 16) {
      VStack(alignment: .leading, spacing: 8) {
        Text(automation.title)
          .type(.xxl, .light, family: .display, lineHeight: 1.1)
          .foregroundStyle(Tokens.text)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
        HStack(spacing: 8) {
          Dot(color: statusColor(automation.status))
          Text(automation.status.rawValue.capitalized).type(.xs, .medium)
            .foregroundStyle(statusColor(automation.status))
          if let next = automation.nextRunAt?.date, automation.status == .active {
            Text("· Next \(app.clock.relative(next))").type(.xs).foregroundStyle(Tokens.textMuted)
          }
        }
        if let reason = automation.statusReason {
          Text(reason).type(.xs).foregroundStyle(Color.palette(.amber, 300)).fixedSize(
            horizontal: false, vertical: true)
        }
      }
      VStack(alignment: .leading, spacing: 10) {
        fact("calendar-clock", automation.kind == .scheduled ? "Schedule" : "Trigger", automation.trigger)
        fact("hash", "Posts to", automation.destination)
        fact("user", "Created by", automation.ownedByYou ? "You" : automation.createdBy.rawValue)
      }
      .padding(16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .panelCard(radius: 10)
      VStack(alignment: .leading, spacing: 8) {
        Text(automation.task.kind == .skill ? "Skill" : "Instruction")
          .type(.xs, .semibold).foregroundStyle(Tokens.text).accessibilityAddTraits(.isHeader)
        MarkdownView(blocks: parseMarkdown(automation.task.text), step: .sm, color: Tokens.text)
      }
      if let url = automation.url {
        Button("Edit on the web") { window.openLink(url) }
          .buttonStyle(.dashboard(.outline))
      }
    }
  }

  private func runs(_ runs: [AutomationRun]) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Text("Recent runs").type(.sm, .semibold).foregroundStyle(Tokens.text)
        Text("\(runs.count)").type(.sm).foregroundStyle(Tokens.textFaint)
      }
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      if runs.isEmpty {
        Text("No runs yet.").type(.sm).foregroundStyle(Tokens.textMuted)
      } else {
        VStack(spacing: 0) {
          ForEach(Array(runs.enumerated()), id: \.offset) { index, run in
            RunRow(run: run).hairline(.top, index == 0 ? .clear : Tokens.borderSubtle)
          }
        }
        .listCard()
      }
    }
    .padding(.top, 8)
  }

  private func fact(_ icon: String, _ label: String, _ value: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Icon(icon, size: 13).foregroundStyle(Tokens.textMuted)
      Text(label).type(.xs).foregroundStyle(Tokens.textMuted).frame(width: 76, alignment: .leading)
      Text(value).type(.xs, .medium).foregroundStyle(Tokens.text).fixedSize(horizontal: false, vertical: true)
    }
    .accessibilityElement(children: .combine)
  }

  private func statusColor(_ status: Automation.Status) -> Color {
    switch status {
    case .active: .palette(.emerald, 400)
    case .blocked: .palette(.amber, 400)
    default: Tokens.textMuted
    }
  }
}
