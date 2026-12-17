import Foundation

extension LinkedWork {
  private var normalizedStatus: String? { status?.rawValue.lowercased() }

  /// Work that can need the reader, which "Linked work" leads with, as the
  /// dashboard's `linkPending`: an open code change, a Thread that needs
  /// input, or work that failed or needs attention.
  public var isPending: Bool {
    switch objectType {
    case .codeChange: normalizedStatus != "merged" && normalizedStatus != "closed"
    case .conversation: normalizedStatus == "needs input"
    default: ["blocked", "error", "failed", "warning"].contains(normalizedStatus ?? "")
    }
  }

  /// The octicon of its type and state, as `objectPresentation` picks it.
  public var iconName: String {
    switch (objectType, normalizedStatus) {
    case (.codeChange, "draft"): "git-pull-request-draft"
    case (.codeChange, "queued"): "git-merge-queue"
    case (.codeChange, "closed"): "git-pull-request-closed"
    case (.codeChange, "merged"): "git-merge"
    case (.codeChange, _): "git-pull-request"
    case (.task, "closed"): "issue-closed"
    case (.task, _): "issue-opened"
    case (.automation, _): "workflow"
    case (.deployment, _): "rocket"
    case (.calendarEvent, _): "calendar"
    case (.conversation, _): "comment-discussion"
    case (.person, _): "person"
    case (.document, _): "file"
    case (.message, _): "comment"
    case (.webPage, _): "globe"
    case (.chart, _): "graph"
    case (.event, _): "pulse"
    case (.trace, _): "rows"
    case (.release, _): "tag"
    case (.dashboard, _): "apps"
    case (.monitor, _), (.alert, _): "bell"
    default: "package"
    }
  }

  /// Its state for a reader, such as "Merged" for `merged`
  /// (`linkStatusLabel`).
  public var statusLabel: String? {
    guard let status = status?.rawValue, !status.isEmpty else { return nil }
    switch status {
    case "closed": return "Closed"
    case "draft": return "Draft"
    case "merged": return "Merged"
    case "open": return "Open"
    case "warning": return "Needs attention"
    default: return status.prefix(1).uppercased() + status.dropFirst()
    }
  }

  /// The reference to show before the title. A Thread's label is
  /// already its title, so it has none, as on the dashboard.
  public var reference: String? {
    title != nil && objectType != .conversation ? label : nil
  }

  /// The row text: the title, or the label when there is no title.
  public var displayTitle: String {
    objectType == .conversation ? label : (title ?? label)
  }
}
