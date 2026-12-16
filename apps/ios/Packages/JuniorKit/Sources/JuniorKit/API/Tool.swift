import Foundation

/// A tool that the app calls, by its MCP name.
public enum Tool: String, Sendable, CaseIterable {
  case getCurrentUser
  case searchThreads, getThread, listThreadMessages, markThreadRead
  case createThread, sendMessage, createAttachmentUpload
  case stopThread, cancelQueuedMessages, archiveThreads, pinThread, updateThread, leaveThread
  case searchInboxItems, countInboxItems, getInboxItem
  case searchAutomations, getAutomation

  /// The REST route that serves it for a sign-in to the REST API.
  var restRoute: RESTRoute {
    switch self {
    case .getCurrentUser: RESTRoute("GET", "/api/people/me")
    case .searchThreads: RESTRoute("GET", "/api/threads")
    case .getThread: RESTRoute("GET", "/api/threads/:threadId/state")
    case .listThreadMessages: RESTRoute("GET", "/api/threads/:threadId/messages")
    case .markThreadRead: RESTRoute("PUT", "/api/threads/:threadId/read-position")
    case .createThread: RESTRoute("POST", "/api/threads")
    case .sendMessage: RESTRoute("POST", "/api/threads/:threadId/messages")
    case .createAttachmentUpload: RESTRoute("POST", "/api/attachment-uploads")
    case .stopThread: RESTRoute("POST", "/api/threads/:threadId/stop")
    case .cancelQueuedMessages: RESTRoute("DELETE", "/api/threads/:threadId/queued-messages")
    case .archiveThreads: RESTRoute("POST", "/api/threads/archive")
    case .pinThread: RESTRoute("PATCH", "/api/threads/:threadId/pin")
    case .updateThread: RESTRoute("PATCH", "/api/threads/:threadId")
    case .leaveThread: RESTRoute("DELETE", "/api/threads/:threadId/participants/me")
    case .searchInboxItems: RESTRoute("GET", "/api/inbox-items")
    case .countInboxItems: RESTRoute("GET", "/api/inbox-items/count")
    case .getInboxItem: RESTRoute("GET", "/api/inbox-items/:id", resultKey: "item")
    case .searchAutomations: RESTRoute("GET", "/api/automations")
    case .getAutomation: RESTRoute("GET", "/api/automations/:id")
    }
  }
}
