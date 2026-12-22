import { describe, expect, it } from "vitest";
import {
  threadEventSchema,
  type ThreadEvent,
  type ThreadEventData,
} from "@/threads/history";
import { projectThreadMessages } from "@/threads/message-projection";

function event(
  seq: number,
  createdAtMs: number,
  data: ThreadEventData,
  turnId?: string,
): ThreadEvent {
  return threadEventSchema.parse({
    schemaVersion: 1,
    seq,
    historyVersion: 0,
    createdAtMs,
    data,
    ...(turnId ? { turnId } : undefined),
  });
}

describe("message projection", () => {
  it("preserves message metadata and marks a handled message", () => {
    expect(
      projectThreadMessages({
        historyFromSeq: 0,
        events: [
          event(0, 1_000, {
            type: "message",
            messageId: "m1",
            role: "user",
            text: "hello",
            meta: {
              author: { userId: "U1", userName: "alice" },
              explicitMention: true,
            },
          }),
          event(1, 3_000, {
            type: "message_handled",
            messageId: "m1",
          }),
          event(2, 4_000, {
            type: "message_handled",
            messageId: "m1",
          }),
        ],
      }),
    ).toEqual([
      {
        id: "m1",
        role: "user",
        text: "hello",
        createdAtMs: 1_000,
        author: { userId: "U1", userName: "alice" },
        meta: {
          explicitMention: true,
          replied: true,
        },
        seq: 0,
      },
    ]);
  });

  it("answers an input from its Turn's end row, and a main-era input from its reply id", () => {
    const repliedById = (events: ThreadEvent[]) =>
      Object.fromEntries(
        projectThreadMessages({ historyFromSeq: 0, events }).map((message) => [
          message.id,
          message.meta?.replied,
        ]),
      );
    const input = (seq: number, messageId: string, turnId?: string) =>
      event(
        seq,
        1_000,
        {
          type: "message",
          messageId,
          role: "user",
          text: "check it",
          meta: { replied: false },
        },
        turnId,
      );
    const reply = (seq: number, messageId: string, turnId?: string) =>
      event(
        seq,
        2_000,
        { type: "message", messageId, role: "assistant", text: "done" },
        turnId,
      );
    const started = (seq: number, turnId: string, inputMessageIds: string[]) =>
      event(seq, 1_000, {
        type: "turn_started",
        turnId,
        inputMessageIds,
        surface: "slack",
      });

    expect(
      repliedById([
        input(0, "open", "t-open"),
        started(1, "t-open", ["open"]),
        reply(2, "t-open:assistant:2", "t-open"),
        input(3, "ended", "t-ended"),
        started(4, "t-ended", ["ended"]),
        event(5, 3_000, {
          type: "turn_completed",
          turnId: "t-ended",
          outcome: "success",
        }),
        input(6, "legacy"),
        started(7, "t-legacy", ["legacy"]),
        reply(8, "t-legacy:assistant:8"),
      ]),
    ).toMatchObject({ open: false, ended: true, legacy: true });
  });

  it("rejects a handled marker without an uncompacted baseline", () => {
    const data = { type: "message_handled" as const, messageId: "missing" };
    expect(() =>
      projectThreadMessages({
        events: [event(0, 1_000, data)],
        historyFromSeq: 0,
      }),
    ).toThrow("before message");
    expect(
      projectThreadMessages({
        events: [event(10, 1_000, data)],
        historyFromSeq: 10,
      }),
    ).toEqual([]);
  });

  it("applies the latest message state without changing its original position", () => {
    expect(
      projectThreadMessages({
        historyFromSeq: 0,
        events: [
          event(0, 1_000, {
            type: "message",
            messageId: "m1",
            role: "user",
            text: "hello",
            meta: { imagesHydrated: false },
          }),
          event(1, 2_000, {
            type: "message_updated",
            messageId: "m1",
            role: "user",
            text: "hello",
            meta: { imagesHydrated: true, imageFileIds: ["F1"] },
          }),
        ],
      }),
    ).toEqual([
      {
        id: "m1",
        role: "user",
        text: "hello",
        createdAtMs: 1_000,
        meta: { imagesHydrated: true, imageFileIds: ["F1"] },
        seq: 0,
      },
    ]);
  });

  it("rejects duplicate recorded baselines", () => {
    expect(() =>
      projectThreadMessages({
        historyFromSeq: 0,
        events: [
          event(0, 1_000, {
            type: "message",
            messageId: "m1",
            role: "user",
            text: "first",
          }),
          event(1, 1_000, {
            type: "message",
            messageId: "m1",
            role: "user",
            text: "conflict",
          }),
        ],
      }),
    ).toThrow("Duplicate message");
  });

  it("preserves canonical event order rather than source timestamps", () => {
    expect(
      projectThreadMessages({
        historyFromSeq: 0,
        events: [
          event(0, 2_000, {
            type: "message",
            messageId: "later",
            role: "assistant",
            text: "later",
          }),
          event(1, 1_000, {
            type: "message",
            messageId: "b",
            role: "user",
            text: "b",
          }),
          event(2, 1_000, {
            type: "message",
            messageId: "a",
            role: "user",
            text: "a",
          }),
        ],
      }).map((message) => message.id),
    ).toEqual(["later", "b", "a"]);
  });
});
