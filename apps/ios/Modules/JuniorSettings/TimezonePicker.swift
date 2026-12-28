import SwiftUI

/// A searchable list of timezones, with "Automatic" first.
struct TimezonePicker: View {
  @Environment(\.dismiss) private var dismiss
  let automatic: String
  @Binding var timezone: String?
  @State private var query = ""

  var body: some View {
    NavigationStack {
      List {
        if query.isEmpty { row(automatic, nil) }
        ForEach(matches, id: \.self) { row($0, $0) }
      }
      .searchable(text: $query)
      .navigationTitle("Timezone")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Cancel") { dismiss() } }
    }
  }

  /// "new york" finds "America/New_York".
  private var matches: [String] {
    let zones = TimeZone.knownTimeZoneIdentifiers
    guard !query.isEmpty else { return zones }
    return zones.filter {
      $0.replacing("_", with: " ").localizedCaseInsensitiveContains(query.replacing("_", with: " "))
    }
  }

  private func row(_ label: String, _ value: String?) -> some View {
    Button {
      timezone = value
      dismiss()
    } label: {
      HStack {
        Text(label).foregroundStyle(.primary)
        Spacer()
        if timezone == value { Image(systemName: "checkmark").accessibilityHidden(true) }
      }
      .contentShape(Rectangle())
    }
    .accessibilityAddTraits(timezone == value ? .isSelected : [])
  }
}
