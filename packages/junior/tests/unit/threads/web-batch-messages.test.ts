import { describe, expect, it } from "vitest";
import { webActorFromUser } from "@/chat/actor";
import { buildWebInboundMessage } from "@/threads/actions/web-input";
import type { InboxItemChangeRecord } from "@/threads/inbox-item-change";
import { webThreadMessage } from "@/turn-inputs/mailbox-input";
import { testViewer } from "../../fixtures/user";

const actor = webActorFromUser(testViewer("alice@example.com"));
const author = { email: actor.email, userName: "alice" };

function webMessage(
  messageId: string,
  reviewItemChange?: InboxItemChangeRecord,
) {
  return webThreadMessage(
    buildWebInboundMessage({
      actor,
      threadId: "local:web:batch",
      message: `Message ${messageId}`,
      messageId,
      ...(reviewItemChange ? { reviewItemChange } : undefined),
    }),
    author,
  );
}

describe("webConversationMessage", () => {
  it("keeps the Inbox item change record of each Message", () => {
    const taken = { kind: "taken", reviewItemId: "item-a" } as const;
    expect(webMessage("a", taken).meta?.reviewItemChanges).toEqual([taken]);
    expect(webMessage("b").meta).not.toHaveProperty("reviewItemChanges");
  });
});
