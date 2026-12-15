import JuniorKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The shared images, a message, and the visibility of the Conversation
/// that Send starts (`createThread`), as Messages' share sheet sends
/// photos with a message. It uses the app's sign-in from the Keychain.
struct ShareView: View {
  let providers: [NSItemProvider]
  let onSent: () -> Void
  let onCancel: () -> Void

  /// Nil when the app is signed out, or signed in to the demo, which takes
  /// no uploads.
  @State private var client: JuniorClient? = {
    let store = KeychainCredentialStore()
    guard let credentials = store.load(), !credentials.server.isDemo else { return nil }
    return JuniorClient(server: credentials.server, store: store, reportError: reportToSentry, traceCall: traceInSentry)
  }()
  @State private var images: [SharedImage] = []
  @State private var loading = true
  @State private var text = ""
  @State private var visibility: ConversationVisibility = .private
  @State private var sending = false
  @State private var error: String?
  @State private var idempotencyKey = UUID()
  @FocusState private var focused: Bool

  /// Most files on one message, as `MAX_INPUT_ATTACHMENTS` on the server.
  private static let limit = 10

  private var message: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  private var canSend: Bool {
    client != nil && !loading && !sending && (!images.isEmpty || !message.isEmpty)
  }

  var body: some View {
    NavigationStack {
      Group {
        if client == nil {
          ContentUnavailableView(
            "Sign in to Junior", systemImage: "person.crop.circle.badge.exclamationmark",
            description: Text("Open Junior and sign in, then share again."))
        } else {
          form
        }
      }
      .navigationTitle("Junior")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", action: onCancel)
        }
        ToolbarItem(placement: .confirmationAction) {
          if sending {
            ProgressView()
          } else {
            Button("Send", action: send).disabled(!canSend)
          }
        }
      }
    }
    .task { await load() }
  }

  private var form: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        ScrollView(.horizontal) {
          HStack(spacing: 8) {
            ForEach(Array(images.enumerated()), id: \.element.id) { index, image in
              Image(uiImage: image.preview)
                .resizable()
                .scaledToFill()
                .frame(width: 80, height: 80)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .accessibilityLabel("Image \(index + 1)")
            }
            if loading { ProgressView().frame(width: 80, height: 80) }
          }
        }
        .scrollIndicators(.hidden)
        TextField("Message Junior…", text: $text, axis: .vertical)
          .lineLimit(3...10)
          .focused($focused)
          .disabled(sending)
        Picker("Visibility", selection: $visibility) {
          Text("Private").tag(ConversationVisibility.private)
          Text("Public").tag(ConversationVisibility.public)
        }
        .pickerStyle(.segmented)
        .disabled(sending)
        if let error {
          Text(error).font(.footnote).foregroundStyle(.red)
        }
      }
      .padding()
    }
    .onAppear { focused = true }
  }

  private func load() async {
    defer { loading = false }
    guard client != nil else { return }
    var failed = false
    let shared = providers.filter { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }
    for provider in shared.prefix(Self.limit) {
      if let image = await SharedImage.load(provider) {
        images.append(image)
      } else {
        failed = true
      }
    }
    if failed { error = "Some images failed to load." }
  }

  private func send() {
    guard let client else { return }
    let files = images.enumerated().map { index, image in
      AttachmentFile(data: image.jpeg, filename: "image-\(index + 1).jpg", contentType: "image/jpeg")
    }
    sending = true
    error = nil
    Task {
      do {
        _ = try await client.startConversation(
          message, files: files, visibility: visibility, idempotencyKey: idempotencyKey)
        onSent()
      } catch {
        sending = false
        self.error = (error as? JuniorAPIError)?.localizedDescription ?? "Message failed to send. Try again."
      }
    }
  }
}
