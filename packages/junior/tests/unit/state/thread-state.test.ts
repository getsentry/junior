import { describe, expect, it } from "vitest";
import {
  buildThreadStatePatch,
  coerceThreadState,
  type ThreadState,
} from "@/threads/thread-state";

describe("conversation state", () => {
  it("ignores any legacy transcript left in the persisted payload", () => {
    const thread = coerceThreadState({
      conversation: {
        messages: [
          {
            id: "1700000000.100",
            role: "user",
            text: "candidate info",
            createdAtMs: 1700000000100,
            meta: { slackTs: "1700000000.100" },
          },
        ],
      },
    });

    expect(thread.messages).toEqual([]);
  });

  it.each([
    { label: "missing conversation", value: {} },
    { label: "invalid processing", value: { conversation: { processing: 5 } } },
  ])("gives each $label fallback its own processing state", ({ value }) => {
    const first = coerceThreadState(value);
    first.processing.activeTurnId = "turn-1";

    const second = coerceThreadState(value);

    expect(second.processing.activeTurnId).toBeUndefined();
  });

  it("keeps processing control in thread scratch", () => {
    const state: ThreadState = coerceThreadState({
      conversation: {
        messages: [
          {
            id: "m1",
            role: "user",
            text: "hello",
            createdAtMs: 1,
          },
        ],
        processing: {
          activeTurnId: "turn-1",
        },
      },
    });

    const patch = buildThreadStatePatch(state);
    expect(patch.conversation.processing.activeTurnId).toBe("turn-1");
  });

  it("omits rebuildable transcript and stats mirrors from the persisted patch", () => {
    const thread = coerceThreadState({
      conversation: { messages: [] },
    });
    thread.messages.push({
      id: "m1",
      role: "user",
      text: "hello",
      createdAtMs: 1,
    });
    thread.historyFromSeq = 1;
    const patch = buildThreadStatePatch(thread);
    expect(patch.conversation).not.toHaveProperty("messages");
    expect(patch.conversation).not.toHaveProperty("historyFromSeq");
    expect(patch.conversation).not.toHaveProperty("piMessages");
    expect(patch.conversation).not.toHaveProperty("stats");
    expect(patch.conversation).not.toHaveProperty("backfill");
  });
});
