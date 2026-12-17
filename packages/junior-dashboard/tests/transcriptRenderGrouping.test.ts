import { describe, expect, it } from "vitest";
import type {
  ThreadReportEvent,
  ThreadReportEventData,
} from "@sentry/junior/api/schema";

import { groupTranscriptMessages } from "../src/client/threads/transcriptRenderModel";
import { threadTranscriptMessages } from "../src/client/threads/eventTranscript";
import type {
  ThreadTranscript,
  TranscriptViewMessage,
} from "../src/client/types";

function event(
  seq: number,
  createdAt: string,
  data: ThreadReportEventData,
): ThreadReportEvent {
  return { seq, createdAt, data };
}

function thread(events: ThreadReportEvent[]): ThreadTranscript {
  return {
    kind: "thread",
    threadId: "conversation-1",
    cumulativeDurationMs: 0,
    displayTitle: "Thread",
    eventHistory: { status: "available" },
    events,
    generatedAt: "2026-01-01T00:01:00.000Z",
    isParticipant: false,
    lastProgressAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "done",
    turnActive: false,
    surface: "internal",
  };
}

describe("transcript render grouping", () => {
  it("keeps terminal failure outcomes as standalone entries", () => {
    const messages: TranscriptViewMessage[] = [
      {
        role: "assistant",
        failureCode: "model_execution_failed",
        sourceSeq: 42,
        timestamp: 1_000,
        parts: [],
      },
    ];
    expect(groupTranscriptMessages(messages)).toEqual([
      {
        key: "42:failure",
        kind: "failure",
        failureCode: "model_execution_failed",
        seq: 42,
        timestamp: 1_000,
      },
    ]);
  });

  it("marks a started Thread whose card shows in a loaded reply", () => {
    const started = (seq: number, childThreadId: string) =>
      event(seq, `2026-01-01T00:00:0${seq}.000Z`, {
        type: "subagent",
        startedSeq: seq,
        startedAt: `2026-01-01T00:00:0${seq}.000Z`,
        childThreadId,
        childKind: "thread",
        subagentKind: "agent",
        task: `Brief for ${childThreadId}`,
        status: "completed",
      });
    const ref = { kind: "object" as const, plugin: "junior", key: "child-1" };
    const current = thread([
      started(1, "child-1"),
      started(2, "child-2"),
      event(3, "2026-01-01T00:00:03.000Z", {
        type: "message",
        messageId: "reply",
        role: "assistant",
        text: "Started a Thread.",
        cards: [ref],
      }),
    ]);
    current.annotations = [
      {
        ...ref,
        objectType: "conversation",
        title: "Child one",
        label: "Child one",
        url: "https://example.com/conversations/child-1",
        status: "working",
        createdAt: current.generatedAt,
        updatedAt: current.generatedAt,
      },
    ];

    const entries = groupTranscriptMessages(threadTranscriptMessages(current));

    expect(
      entries.flatMap((entry) =>
        entry.kind === "subagent"
          ? [
              {
                id: entry.part.childThreadId,
                replyCard: entry.replyCard,
                task: entry.part.task,
                timestamp: entry.timestamp,
              },
            ]
          : [],
      ),
    ).toEqual([
      {
        id: "child-1",
        replyCard: true,
        task: "Brief for child-1",
        timestamp: Date.parse("2026-01-01T00:00:01.000Z"),
      },
      {
        id: "child-2",
        replyCard: false,
        task: "Brief for child-2",
        timestamp: Date.parse("2026-01-01T00:00:02.000Z"),
      },
    ]);
  });

  it("keeps row identities stable when earlier events are prepended", () => {
    const current = threadTranscriptMessages(
      thread([
        event(10, "2026-01-01T00:00:10.000Z", {
          type: "tool_calls",
          calls: [
            {
              toolCallId: "search-10",
              name: "search",
              status: "completed",
              startedSeq: 6,
              startedAt: "2026-01-01T00:00:06.000Z",
              output: { matches: 1 },
            },
          ],
        }),
        event(11, "2026-01-01T00:00:11.000Z", {
          type: "message",
          messageId: "answer-11",
          role: "assistant",
          text: "current answer",
        }),
      ]),
    );
    const prepended = threadTranscriptMessages(
      thread([
        event(5, "2026-01-01T00:00:05.000Z", {
          type: "message",
          messageId: "question-5",
          role: "user",
          text: "earlier question",
        }),
        event(6, "2026-01-01T00:00:06.000Z", {
          type: "tool_calls",
          calls: [
            {
              toolCallId: "search-10",
              name: "search",
              status: "running",
            },
          ],
        }),
        event(10, "2026-01-01T00:00:10.000Z", {
          type: "tool_calls",
          calls: [
            {
              toolCallId: "search-10",
              name: "search",
              status: "completed",
              startedSeq: 6,
              startedAt: "2026-01-01T00:00:06.000Z",
              output: { matches: 1 },
            },
          ],
        }),
        event(11, "2026-01-01T00:00:11.000Z", {
          type: "message",
          messageId: "answer-11",
          role: "assistant",
          text: "current answer",
        }),
      ]),
    );

    const currentKeys = groupTranscriptMessages(current).map(
      (entry) => entry.key,
    );
    const prependedKeys = groupTranscriptMessages(prepended).map(
      (entry) => entry.key,
    );

    expect(current[0]).toMatchObject({
      sourceSeq: 6,
      timestamp: Date.parse("2026-01-01T00:00:06.000Z"),
      parts: [{ id: "search-10", status: "completed" }],
    });
    expect(currentKeys).toEqual(["tool:search-10", "11:message:0"]);
    expect(prependedKeys.slice(-currentKeys.length)).toEqual(currentKeys);
  });
});
