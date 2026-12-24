import { describe, expect, it } from "vitest";
import { inputMessageEvent } from "@/turn-records/input-message";

describe("inputMessageEvent", () => {
  it("drops Message meta fields that an earlier release saved with the input", () => {
    const event = inputMessageEvent({
      inputId: "input-1",
      actorIdentityId: null,
      sentAt: new Date(1_000),
      source: {
        kind: "web",
        visibility: "private",
        threadId: "web:conversation-1",
      },
      payload: {
        message: {
          messageId: "web:message-1",
          text: "hello",
          meta: {
            attachmentCount: 1,
            imageAttachmentCount: 1,
            explicitMention: true,
            source: "web",
          },
        },
      },
    });

    expect(event.data.meta).toEqual({ explicitMention: true, source: "web" });
  });
});
