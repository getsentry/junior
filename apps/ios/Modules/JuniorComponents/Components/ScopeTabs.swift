import SwiftUI

/// One choice of `ScopeTabs`. A tab with an icon shows it in place of its label.
public struct ScopeTab<Scope: Hashable>: Identifiable {
  public let id: Scope
  public let label: String
  public var icon: String?
  public var count: Int?

  public init(_ id: Scope, label: String, icon: String? = nil, count: Int? = nil) {
    self.id = id
    self.label = label
    self.icon = icon
    self.count = count
  }
}

/// Segmented filter above a list, as the dashboard shows it on a phone
/// (`ScopeTabs.tsx`).
public struct ScopeTabs<Scope: Hashable>: View {
  public let label: String
  public let tabs: [ScopeTab<Scope>]
  @Binding public var selection: Scope

  public init(label: String, tabs: [ScopeTab<Scope>], selection: Binding<Scope>) {
    self.label = label
    self.tabs = tabs
    self._selection = selection
  }

  public var body: some View {
    HStack(spacing: 2) {
      ForEach(tabs) { tab in
        let selected = tab.id == selection
        Button {
          selection = tab.id
        } label: {
          HStack(spacing: 4) {
            if let icon = tab.icon {
              Icon(icon, size: 16, stroke: 1.9)
            } else {
              Text(tab.label)
            }
            if let count = tab.count {
              Text("\(count)").monospacedDigit().foregroundStyle(Tokens.textFaint)
            }
          }
          .type(.xs, .medium)
          .lineLimit(1)
          .foregroundStyle(selected ? Tokens.text : Tokens.textMuted)
          .frame(maxWidth: .infinity)
          .frame(height: 32)
          .background(selected ? Tokens.surfaceActive : .clear, in: RoundedRectangle(cornerRadius: 6))
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(tab.label)
        .accessibilityValue(tab.count.map(String.init) ?? "")
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
    .padding(2)
    .background(Tokens.fillSoft, in: RoundedRectangle(cornerRadius: 8))
    .accessibilityElement(children: .contain)
    .accessibilityLabel(label)
  }
}
