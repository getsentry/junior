import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// Route `/automations` (`searchAutomations`): the Automations the viewer can
/// see, grouped by state. Changes happen on the web.
public struct AutomationsScreen: View {
  @Environment(AppModel.self) private var app
  @State private var automations: [Automation] = []
  @State private var total = 0
  @State private var page = 1
  @State private var loaded = false
  @State private var loadingMore = false
  @State private var error: JuniorAPIError?
  @State private var query = ""
  @State private var scope = "all"
  @State private var state = "all"
  @State private var openSections: Set<String> = []

  public init() {}

  public var body: some View {
    VStack(spacing: 0) {
      AppHeader(title: app.agentName)
      ScrollView {
        VStack(alignment: .leading, spacing: 24) {
          VStack(alignment: .leading, spacing: 16) {
            PageTitle(title: "Automations")
            HStack(spacing: 8) {
              SearchField(placeholder: "Search automations", text: $query)
              FilterMenu(active: scope != "all" || state != "all") {
                Picker("Show", selection: $scope) {
                  Text("All automations").tag("all")
                  Text("Created by me").tag("mine")
                  Text("Needs attention").tag("attention")
                }
                Picker("State", selection: $state) {
                  Text("Any state").tag("all")
                  Text("Active").tag("active")
                  Text("Paused").tag("paused")
                  Text("Blocked").tag("blocked")
                  Text("Completed").tag("completed")
                }
              }
            }
          }
          content
        }
        .padding(16)
      }
      .refreshable { await load() }
    }
    .background(Tokens.bg)
    .toolbar(.hidden, for: .navigationBar)
    .task(id: [query, scope, state]) {
      if loaded { try? await Task.sleep(for: .milliseconds(250)) }
      if !Task.isCancelled { await load() }
    }
  }

  @ViewBuilder private var content: some View {
    if !loaded {
      VStack(spacing: 0) {
        ForEach(0..<3, id: \.self) { _ in
          HStack {
            VStack(alignment: .leading, spacing: 8) {
              Skeleton(width: 180, height: 16)
              Skeleton(width: 140, height: 12)
            }
            Spacer()
            Skeleton(width: 70, height: 12)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
        }
      }
      .listCard()
    } else if let error, automations.isEmpty {
      EmptyBox(text: error.localizedDescription) { Task { await load() } }
    } else if automations.isEmpty {
      EmptyBox(
        text: query.isEmpty && scope == "all" && state == "all"
          ? "No automations yet. Ask \(app.agentName) to schedule one." : "No automations match.")
    } else {
      ForEach(sections, id: \.id) { section in
        let foldable = section.id == "paused" || section.id == "completed"
        let open = !foldable || openSections.contains(section.id)
        VStack(alignment: .leading, spacing: 10) {
          if foldable {
            Button {
              if open { openSections.remove(section.id) } else { openSections.insert(section.id) }
            } label: {
              HStack(spacing: 6) {
                Icon("chevron-right", size: 14).rotationEffect(.degrees(open ? 90 : 0))
                Text("\(section.title) \(section.items.count)")
              }
              .type(.xs, .medium)
              .foregroundStyle(Tokens.textMuted)
            }
            .buttonStyle(.plain)
          } else {
            HStack(spacing: 8) {
              Text(section.title).type(.sm, .semibold).foregroundStyle(Tokens.text)
              Text("\(section.items.count)").type(.sm).foregroundStyle(Tokens.textFaint)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
          }
          if open {
            VStack(spacing: 0) {
              ForEach(Array(section.items.enumerated()), id: \.element.id) { index, automation in
                AutomationRow(automation: automation)
                  .hairline(.top, index == 0 ? .clear : Tokens.borderSubtle)
              }
            }
            .listCard()
          }
        }
      }
      if automations.count < total {
        Button(loadingMore ? "Loading…" : "Load more") { Task { await loadMore() } }
          .buttonStyle(.dashboard(.ghost))
          .disabled(loadingMore)
          .frame(maxWidth: .infinity)
      }
    }
  }

  /// Needs attention, Active, Paused, Completed, as the dashboard groups them.
  private var sections: [(id: String, title: String, items: [Automation])] {
    let order: [(String, String, (Automation) -> Bool)] = [
      ("attention", "Needs attention", { $0.status == "blocked" || $0.lastRunStatus == "failed" }),
      ("active", "Active", { $0.status == "active" }),
      ("paused", "Paused", { $0.status == "paused" }),
      ("completed", "Completed", { $0.status == "completed" }),
    ]
    var remaining = automations
    return order.compactMap { id, title, matches in
      let items = remaining.filter(matches)
      remaining.removeAll(where: matches)
      return items.isEmpty ? nil : (id, title, items)
    }
  }

  private var arguments: [String: JSONValue] {
    var arguments: [String: JSONValue] = ["scope": .string(scope), "state": .string(state)]
    let trimmed = query.trimmingCharacters(in: .whitespaces)
    if !trimmed.isEmpty { arguments["q"] = .string(trimmed) }
    return arguments
  }

  private func load() async {
    do {
      let list = try await app.call(.searchAutomations, arguments, as: AutomationList.self)
      automations = list.automations
      total = list.total
      page = 1
      error = nil
    } catch let error as JuniorAPIError {
      self.error = error
    } catch {}
    loaded = true
  }

  private func loadMore() async {
    loadingMore = true
    defer { loadingMore = false }
    var next = arguments
    next["page"] = .number(Double(page + 1))
    guard let list = try? await app.call(.searchAutomations, next, as: AutomationList.self) else { return }
    let known = Set(automations.map(\.id))
    automations += list.automations.filter { !known.contains($0.id) }
    total = list.total
    page += 1
  }
}
