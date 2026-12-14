import { describe, expect, it } from "vitest";
import {
  buildThreadStatePatch,
  coerceThreadState,
  type ThreadState,
} from "@/chat/state/thread";

describe("conversation state", () => {
  it("defaults vision cache when missing from persisted state", () => {
    const thread = coerceThreadState({
      conversation: {
        schemaVersion: 1,
        messages: [],
      },
    });

    expect(thread.vision.byFileId).toEqual({});
  });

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
        vision: {
          byFileId: {
            F123: {
              summary: "Candidate name appears as Jane Doe.",
              analyzedAtMs: 1700000000500,
            },
            bad: {
              summary: "",
              analyzedAtMs: 10,
            },
          },
        },
      },
    });

    // The visible transcript lives in SQL events now; a legacy transcript
    // mirror in a persisted payload is dropped on read.
    expect(thread.messages).toEqual([]);
    expect(thread.vision.byFileId).toEqual({
      F123: {
        summary: "Candidate name appears as Jane Doe.",
        analyzedAtMs: 1700000000500,
      },
    });
  });

  it("ignores legacy MCP pending auth without an attempt id", () => {
    const thread = coerceThreadState({
      conversation: {
        processing: {
          pendingAuth: {
            kind: "mcp",
            provider: "notion",
            actorId: "U123",
            sessionId: "turn-1",
            linkSentAtMs: 1,
          },
        },
      },
    });

    expect(thread.processing.pendingAuth).toBeUndefined();
  });

  it.each([
    { label: "missing conversation", value: {} },
    { label: "invalid processing", value: { conversation: { processing: 5 } } },
  ])("gives each $label fallback its own processing state", ({ value }) => {
    const first = coerceThreadState(value);
    first.processing.pendingAuth = {
      kind: "plugin",
      provider: "github",
      actorId: "U123",
      sessionId: "turn-1",
      linkSentAtMs: 1,
    };

    const second = coerceThreadState(value);

    expect(second.processing.pendingAuth).toBeUndefined();
  });

  it("coerces message image file ids and vision summaries", () => {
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
        vision: {
          byFileId: {
            F123: {
              summary: "Candidate name appears as Jane Doe.",
              analyzedAtMs: 1700000000500,
            },
            bad: {
              summary: "",
              analyzedAtMs: 10,
            },
          },
        },
      },
    });

    // The visible transcript lives in SQL events now; a legacy transcript
    // mirror in a persisted payload is dropped on read.
    expect(thread.messages).toEqual([]);
    expect(thread.vision.byFileId).toEqual({
      F123: {
        summary: "Candidate name appears as Jane Doe.",
        analyzedAtMs: 1700000000500,
      },
    });
  });

  it("includes processing control but omits vision cache from thread scratch", () => {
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
          pendingAuth: {
            kind: "plugin",
            provider: "github",
            actorId: "U123",
            sessionId: "turn-1",
            linkSentAtMs: 10,
          },
        },
        vision: {
          byFileId: {
            F321: {
              summary: "Text includes staff engineer at Example Inc.",
              analyzedAtMs: 99,
            },
          },
        },
      },
    });

    const patch = buildThreadStatePatch(state);
    expect(patch.conversation).not.toHaveProperty("vision");
    expect(patch.conversation.processing.activeTurnId).toBe("turn-1");
    expect(patch.conversation.processing.pendingAuth).toMatchObject({
      kind: "plugin",
      provider: "github",
    });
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
    // Model history lives in the SQL ConversationEventStore; thread-state carries no mirror.
    expect(patch.conversation).not.toHaveProperty("piMessages");
    // Rebuildable working data does not belong in Redis scratch.
    expect(patch.conversation).not.toHaveProperty("stats");
    expect(patch.conversation).not.toHaveProperty("backfill");
  });
});
