#if DEBUG
  import Foundation
  import JuniorKit
  import JuniorState

  extension ThreadModel {
    /// A loaded Thread, for previews.
    static func preview(turnActive: Bool) -> ThreadModel {
      let model = ThreadModel(threadId: "preview")
      model.state = decoded(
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

  extension Space {
    static var previews: [Space] {
      decoded(
        """
        [
          { "id": "billing", "name": "Billing migration", "visibility": "public", "rootThreadId": "billing-root" },
          { "id": "mobile", "name": "Mobile app", "visibility": "public", "rootThreadId": "mobile-root" },
          { "id": "pricing", "name": "Pricing launch", "visibility": "private", "rootThreadId": "pricing-root" }
        ]
        """)
    }
  }

  extension MCPThread {
    /// Threads from today, yesterday, and last month, for previews.
    static var previews: [MCPThread] {
      decoded(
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
      decoded(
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

  private func decoded<Value: Decodable>(_ json: String) -> Value {
    do {
      return try JSONDecoder.junior.decode(Value.self, from: Data(json.utf8))
    } catch {
      fatalError("Preview data does not decode: \(error)")
    }
  }
#endif
