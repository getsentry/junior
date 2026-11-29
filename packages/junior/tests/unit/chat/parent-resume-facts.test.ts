import { describe, expect, it } from "vitest";
import { parentMessageAuthor } from "@/chat/child-agents/parent-message";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import type { ConversationMessage } from "@/chat/state/conversation";
import { turnInputFactsFromConversationMessage } from "@/chat/task-execution/mailbox-turn";

const parentTask: ConversationMessage = {
  author: parentMessageAuthor("parent-conversation"),
  createdAtMs: 1,
  id: "task",
  meta: { fromParentAgent: true },
  role: "user",
  text: "Do the task.",
};

describe("turnInputFactsFromConversationMessage", () => {
  it("restores a parent task only from its saved Actor and Source", () => {
    expect(
      turnInputFactsFromConversationMessage(parentTask, {
        conversationId: "child",
        savedActor: EVENT_SYSTEM_ACTOR,
        savedSource: { kind: "parent_message" },
      }),
    ).toMatchObject({
      actor: EVENT_SYSTEM_ACTOR,
      source: { kind: "parent_message" },
    });
  });

  it("fails closed when a parent task's Turn lost its Source", () => {
    // It never falls through to a web person Actor built from the author.
    expect(
      turnInputFactsFromConversationMessage(parentTask, {
        conversationId: "child",
        savedActor: EVENT_SYSTEM_ACTOR,
      }),
    ).toBeUndefined();
    expect(
      turnInputFactsFromConversationMessage(parentTask, {
        conversationId: "child",
      }),
    ).toBeUndefined();
  });
});
