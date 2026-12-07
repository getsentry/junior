import { createEventSource, type Source } from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import { EVENT_WAIT_PER_EXTRA_MESSAGE_MS } from "@/chat/task-execution/mailbox-turn";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import type { WaitingInput } from "@/core/turn/place";
import { decidePlacement } from "@/turn-steps/placement-rules";

const T0 = Date.UTC(2026, 10, 28, 8, 0, 0);

const PERSON: Source = {
  kind: "web",
  visibility: "private",
  conversationId: "web:conversation-1",
};
const EVENT = createEventSource({
  eventKey: "event-key",
  eventType: "pull_request.merged",
  identifier: "getsentry/junior#1",
  namespace: "github",
});
const PARENT_ID = "agent:parent";
const PARENT: Source = {
  kind: "parent_message",
  parentConversationId: PARENT_ID,
};

function input(
  inputId: string,
  source: Source,
  sentAtMs: number,
  receivedAtMs = sentAtMs,
) {
  return {
    inputId,
    groupKey: source.kind,
    delivery: "defer",
    source,
    sentAt: new Date(sentAtMs),
    receivedAt: new Date(receivedAtMs),
  } satisfies WaitingInput;
}

describe("decidePlacement", () => {
  it("places a person's input first and automated input after it", () => {
    const decided = decidePlacement({
      inputs: [input("parent", PARENT, T0), input("person", PERSON, T0 + 1)],
      storedParent: PARENT_ID,
      stoppedAtMs: undefined,
      eventWaitMs: DEFAULT_EVENT_WAIT_MS,
      nowMs: T0 + 2,
    });

    expect(decided).toEqual({
      decisions: new Map([
        ["parent", { kind: "place", rank: 1 }],
        ["person", { kind: "place", rank: 0 }],
      ]),
    });
  });

  it("drops a parent message that is not from the stored parent", () => {
    const decided = decidePlacement({
      inputs: [
        input("other", PARENT, T0),
        input("unnamed", { kind: "parent_message" }, T0),
      ],
      storedParent: "agent:other-parent",
      stoppedAtMs: undefined,
      eventWaitMs: DEFAULT_EVENT_WAIT_MS,
      nowMs: T0 + 1,
    });

    expect(decided).toEqual({
      decisions: new Map([
        ["other", { kind: "drop" }],
        ["unnamed", { kind: "drop" }],
      ]),
    });
  });

  it("holds Events until the batching window of the oldest one ends, 5 s longer per extra Event, then places them", () => {
    const waiting = [
      input("first", EVENT, T0),
      input("second", EVENT, T0 + 10_000),
    ];
    const windowEndMs =
      T0 + DEFAULT_EVENT_WAIT_MS + EVENT_WAIT_PER_EXTRA_MESSAGE_MS;

    const during = decidePlacement({
      inputs: waiting,
      stoppedAtMs: undefined,
      eventWaitMs: DEFAULT_EVENT_WAIT_MS,
      nowMs: T0 + 20_000,
    });
    const after = decidePlacement({
      inputs: waiting,
      stoppedAtMs: undefined,
      eventWaitMs: DEFAULT_EVENT_WAIT_MS,
      nowMs: windowEndMs,
    });

    expect(during.decisions).toEqual(
      new Map([
        ["first", { kind: "hold", until: windowEndMs }],
        ["second", { kind: "hold", until: windowEndMs }],
      ]),
    );
    expect(after.decisions).toEqual(
      new Map([
        ["first", { kind: "place", rank: 1 }],
        ["second", { kind: "place", rank: 1 }],
      ]),
    );
  });

  it("starts the batching window when an Event arrives, not when it occurred", () => {
    // The webhook landed a minute after the Event occurred.
    const late = input("late", EVENT, T0, T0 + 60_000);

    const decided = decidePlacement({
      inputs: [late],
      stoppedAtMs: undefined,
      eventWaitMs: DEFAULT_EVENT_WAIT_MS,
      nowMs: T0 + 60_000,
    });

    expect(decided.decisions).toEqual(
      new Map([
        ["late", { kind: "hold", until: T0 + 60_000 + DEFAULT_EVENT_WAIT_MS }],
      ]),
    );
  });

  it("ends the batching window by the time it is given, not the host clock", () => {
    // The host clock lags the database's, which set `receivedAt`.
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    try {
      const decided = decidePlacement({
        inputs: [input("event", EVENT, T0, T0)],
        stoppedAtMs: undefined,
        eventWaitMs: DEFAULT_EVENT_WAIT_MS,
        nowMs: T0 + DEFAULT_EVENT_WAIT_MS,
      });

      expect(decided.decisions).toEqual(
        new Map([["event", { kind: "place", rank: 1 }]]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a person's input or parent message sent by the stop, and keeps Events as notes while stopped", () => {
    const decided = decidePlacement({
      inputs: [
        input("before", PERSON, T0),
        input("parent", PARENT, T0),
        input("event", EVENT, T0 + 2),
      ],
      storedParent: PARENT_ID,
      stoppedAtMs: T0 + 1,
      eventWaitMs: DEFAULT_EVENT_WAIT_MS,
      nowMs: T0 + DEFAULT_EVENT_WAIT_MS * 2,
    });

    expect(decided).toEqual({
      decisions: new Map([
        ["before", { kind: "drop" }],
        ["parent", { kind: "drop" }],
        ["event", { kind: "drop" }],
      ]),
      kept: { inputIds: ["event"], reason: "stop" },
    });
  });

  it("ends the stop for a person's input or parent message sent after it, and keeps the Events that wait with it as notes", () => {
    const decided = decidePlacement({
      inputs: [
        input("before", PERSON, T0),
        input("event", EVENT, T0 + 2),
        input("after", PERSON, T0 + 3),
        input("parent", PARENT, T0 + 4),
        input("latest", PERSON, T0 + 4),
      ],
      storedParent: PARENT_ID,
      stoppedAtMs: T0 + 1,
      eventWaitMs: DEFAULT_EVENT_WAIT_MS,
      nowMs: T0 + 5,
    });

    expect(decided).toEqual({
      decisions: new Map([
        ["before", { kind: "drop" }],
        ["event", { kind: "drop" }],
        ["after", { kind: "place", rank: 0 }],
        ["parent", { kind: "place", rank: 1 }],
        ["latest", { kind: "place", rank: 0 }],
      ]),
      kept: { inputIds: ["event"], reason: "stop" },
      resumeAtMs: T0 + 4,
    });
  });

  it("keeps Events as notes at the automated-Turn limit, until a person's input ends it", () => {
    const event = input("event", EVENT, T0);

    expect(
      decidePlacement({
        inputs: [event],
        stoppedAtMs: undefined,
        atTurnLimit: true,
        eventWaitMs: DEFAULT_EVENT_WAIT_MS,
        nowMs: T0 + DEFAULT_EVENT_WAIT_MS,
      }),
    ).toEqual({
      decisions: new Map([["event", { kind: "drop" }]]),
      kept: { inputIds: ["event"], reason: "limit" },
    });
    expect(
      decidePlacement({
        inputs: [event, input("person", PERSON, T0 + 1)],
        stoppedAtMs: undefined,
        atTurnLimit: true,
        eventWaitMs: DEFAULT_EVENT_WAIT_MS,
        nowMs: T0 + DEFAULT_EVENT_WAIT_MS,
      }),
    ).toEqual({
      decisions: new Map([
        ["event", { kind: "place", rank: 1 }],
        ["person", { kind: "place", rank: 0 }],
      ]),
      resumeAtMs: T0 + 1,
    });
  });
});
