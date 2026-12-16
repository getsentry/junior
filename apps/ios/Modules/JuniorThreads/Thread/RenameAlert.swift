import JuniorKit
import SwiftUI

extension View {
  /// Ask for a new title while `thread` is set
  /// (`RenameThreadDialog.tsx`). Save is off until the title changes.
  func renameAlert(
    _ thread: Binding<MCPThread?>, onSave: @escaping (MCPThread, String) -> Void
  ) -> some View {
    modifier(RenameAlert(thread: thread, onSave: onSave))
  }
}

private struct RenameAlert: ViewModifier {
  @Binding var thread: MCPThread?
  let onSave: (MCPThread, String) -> Void
  @State private var draft = ""
  /// The Thread that the alert shows. It is set only after `draft`
  /// holds its title, so the field never opens empty.
  @State private var shown: MCPThread?

  func body(content: Content) -> some View {
    content
      .alert(
        "Rename thread",
        isPresented: Binding(
          get: { shown != nil },
          set: {
            if !$0 {
              shown = nil
              thread = nil
            }
          }),
        presenting: shown
      ) { row in
        TextField("Title", text: $draft)
        Button("Cancel", role: .cancel) {}
        Button("Save") {
          if let title = renamedTitle(draft, current: row.title) { onSave(row, title) }
        }
        .disabled(renamedTitle(draft, current: row.title) == nil)
      }
      .onChange(of: thread?.threadId, initial: true) {
        draft = thread?.title ?? ""
        shown = thread
      }
  }
}
