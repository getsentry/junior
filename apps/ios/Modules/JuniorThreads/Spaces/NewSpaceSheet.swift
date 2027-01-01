import JuniorComponents
import JuniorKit
import JuniorState
import SwiftUI

/// The form for a new Space (`SpaceFormDialog.tsx`). It opens the Space that
/// it creates.
struct NewSpaceSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(WindowModel.self) private var window
  @Environment(\.dismiss) private var dismiss
  @State private var draft = NewSpace()
  @State private var creating = false
  @State private var error: String?
  @FocusState private var nameFocused: Bool
  /// Previews have no cursor, which would change the shot.
  private var focusesName = true

  init() {}

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        Text("New Space")
          .type(.lg, .semibold)
          .foregroundStyle(Tokens.text)
          .accessibilityAddTraits(.isHeader)
        name
        instructions
        visibility
        coordinator
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(16)
      .padding(.top, 8)
      .disabled(creating)
    }
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom, spacing: 0) { footer }
    .background(Tokens.bg)
    .interactiveDismissDisabled(creating)
    .onAppear { nameFocused = focusesName }
    .onChange(of: draft.name) { draft.limitLengths() }
    .onChange(of: draft.instructions) { draft.limitLengths() }
  }

  private var name: some View {
    VStack(alignment: .leading, spacing: 8) {
      label("Name")
      TextField("Billing migration", text: $draft.name)
        .focused($nameFocused)
        .submitLabel(.done)
        .dashboardInput()
        .accessibilityLabel("Name")
    }
  }

  private var instructions: some View {
    VStack(alignment: .leading, spacing: 8) {
      label("Instructions")
      TextField("Optional", text: $draft.instructions, axis: .vertical)
        .lineLimit(3...8)
        .dashboardTextArea()
        .accessibilityLabel("Instructions")
      help("Every Thread in this Space follows these.")
    }
  }

  private var visibility: some View {
    VStack(alignment: .leading, spacing: 8) {
      label("Visibility")
      OptionButton(
        "Public", description: "Anyone in the organization can find and read it.",
        picked: draft.visibility == .public
      ) { draft.visibility = .public }
      OptionButton(
        "Private", description: "Only members can find and read it.", picked: draft.visibility == .private
      ) { draft.visibility = .private }
    }
  }

  private var coordinator: some View {
    Toggle(isOn: $draft.coordinator) {
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 8) {
          label("Coordinator")
          TagChip(label: "Experimental") { EmptyView() }
        }
        help("\(app.agentName) splits the work into Threads and checks each result, instead of doing it here.")
      }
    }
  }

  private var footer: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let error { InlineError(text: error) }
      HStack(spacing: 8) {
        Spacer(minLength: 0)
        Button("Cancel") { dismiss() }
          .buttonStyle(.dashboard(.outline))
          .disabled(creating)
        Button(creating ? "Creating…" : "Create Space", action: create)
          .buttonStyle(.dashboard(.primary))
          .disabled(creating || !draft.isComplete)
      }
    }
    .padding(16)
    .background(Tokens.bg)
    .hairline(.top, Tokens.borderSubtle)
  }

  private func label(_ text: String) -> some View {
    Text(text).type(.sm, .semibold).foregroundStyle(Tokens.text)
  }

  private func help(_ text: String) -> some View {
    Text(text).type(.xs).foregroundStyle(Tokens.textMuted).fixedSize(horizontal: false, vertical: true)
  }

  private func create() {
    creating = true
    error = nil
    Task {
      defer { creating = false }
      do {
        let space = try await app.call(.createSpace, draft.arguments, as: Space.self)
        app.didWrite()
        window.path = [.space(space)]
        dismiss()
      } catch {
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Could not create the Space. Try again."
      }
    }
  }
}

#if DEBUG
  extension NewSpaceSheet {
    fileprivate init(previewing draft: NewSpace) {
      _draft = State(initialValue: draft)
      focusesName = false
    }

    fileprivate func previewed(_ scheme: ColorScheme = .dark) -> some View {
      let app = AppModel.preview
      return environment(app).environment(WindowModel(app: app)).preferredColorScheme(scheme)
    }
  }

  extension NewSpace {
    fileprivate static var preview: NewSpace {
      var draft = NewSpace()
      draft.name = "Data exports"
      draft.instructions = "Keep the old CSV format until every customer has moved."
      draft.visibility = .private
      return draft
    }
  }

  #Preview("New Space") { NewSpaceSheet(previewing: NewSpace()).previewed() }
  #Preview("New Space, filled") { NewSpaceSheet(previewing: .preview).previewed() }
  #Preview("New Space, light") { NewSpaceSheet(previewing: .preview).previewed(.light) }
#endif
