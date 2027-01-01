#if DEBUG
  import Foundation
  import JuniorKit
  import JuniorState

  extension ThreadModel {
    /// A loaded Thread, for previews.
    static func preview(turnActive: Bool) -> ThreadModel {
      let model = ThreadModel(threadId: "preview")
      model.state = decodedPreview(
        """
        {
          "thread": {
            "threadId": "preview", "title": "Investigate checkout latency", "status": "idle",
            "turnActive": \(turnActive), "treeState": "idle", "surface": "api",
            "startedAt": "2026-08-07T11:50:00.000Z", "lastSeenAt": "2026-08-07T11:58:00.000Z"
          },
          "pendingMessages": [], "cursor": "preview"
        }
        """)
      return model
    }
  }

  extension MCPThread {
    /// Threads from today, yesterday, and last month, for previews.
    static var previews: [MCPThread] {
      decodedPreview(
        """
        [
          {
            "threadId": "invoices", "title": "Compare invoice totals", "status": "needs_input",
            "turnActive": false, "treeState": "needs_input", "surface": "api",
            "startedAt": "2026-08-07T11:20:00.000Z", "lastSeenAt": "2026-08-07T11:40:00.000Z"
          },
          {
            "threadId": "webhooks", "title": "Retry failed webhooks", "status": "done",
            "turnActive": false, "treeState": "done", "surface": "api",
            "startedAt": "2026-08-06T09:00:00.000Z", "lastSeenAt": "2026-08-06T10:30:00.000Z"
          },
          {
            "threadId": "export", "title": "Export the old customer records", "status": "failed",
            "turnActive": false, "treeState": "failed", "surface": "api",
            "startedAt": "2026-07-10T09:00:00.000Z", "lastSeenAt": "2026-07-10T10:30:00.000Z"
          }
        ]
        """)
    }
  }

  extension MCPMessage {
    /// A question and a Reply with each common Markdown block, for previews.
    static var previews: [MCPMessage] {
      decodedPreview(
        #"""
        [
          {
            "seq": 1, "messageId": "question", "createdAt": "2026-08-07T11:50:00.000Z", "role": "user",
            "author": "Ada Lovelace", "text": "Why is checkout slow since the last deploy?"
          },
          {
            "seq": 2, "messageId": "reply", "createdAt": "2026-08-07T11:58:00.000Z", "role": "assistant",
            "text": "The slow part is an **N+1 query** in `project_lookup`:\n\n- It started with the 11:20 deploy.\n- Only carts with many items are slow.\n\n```python\nfor item in cart.items:\n    item.project = lookup(item.project_id)\n```\n\n| Percentile | Before | After |\n| --- | --- | --- |\n| p50 | 80 ms | 95 ms |\n| p95 | 210 ms | 1,900 ms |"
          }
        ]
        """#)
    }
  }
#endif
