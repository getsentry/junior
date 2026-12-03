#if DEBUG
  import JuniorState
  import SwiftUI

  /// Debug builds: change the launch arguments (`LaunchArgument`) that work
  /// while the app runs. A change is saved, so it lasts across launches until
  /// it is cleared here. A launch argument wins over a saved value.
  struct DebugMenu: View {
    @Environment(AppModel.self) private var app
    @Environment(WindowModel.self) private var window
    @Environment(\.dismiss) private var dismiss
    @State private var signInWithoutSheet = LaunchArgument.signInWithoutSheet.boolValue
    @State private var path = ""

    var body: some View {
      NavigationStack {
        Form {
          Section {
            Toggle("Fixed time", isOn: fixed)
            if app.fixedNow != nil {
              DatePicker("Time", selection: fixedNow)
            }
          } footer: {
            Text("Relative times count from this time, as in the screenshots.")
          }
          Section {
            Toggle("Sign in without the browser sheet", isOn: $signInWithoutSheet)
              .onChange(of: signInWithoutSheet) { _, on in
                LaunchArgument.signInWithoutSheet.boolValue = on
              }
          } footer: {
            Text("Only the mock server approves a sign-in without the sheet.")
          }
          Section("Open a dashboard path") {
            TextField("/inbox?item=…", text: $path)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
            Button("Open") {
              window.open(dashboardPath: path)
              dismiss()
            }
            .disabled(!path.hasPrefix("/"))
          }
          Section("Launch arguments") {
            ForEach(LaunchArgument.allCases, id: \.self) { argument in
              LabeledContent(argument.flag, value: argument.stringValue ?? "none")
            }
          }
        }
        .navigationTitle("Debug")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { dismiss() } }
      }
    }

    private var fixed: Binding<Bool> {
      Binding(get: { app.fixedNow != nil }, set: { setFixedNow($0 ? Date() : nil) })
    }

    private var fixedNow: Binding<Date> {
      Binding(get: { app.fixedNow ?? Date() }, set: { setFixedNow($0) })
    }

    private func setFixedNow(_ date: Date?) {
      app.fixedNow = date
      LaunchArgument.fixedNow.stringValue = date?.formatted(.iso8601)
    }
  }
#endif
