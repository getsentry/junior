import { createEventSource, type Source } from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import { EVENT_WAIT_MS } from "@/chat/events/notification";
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
    heldAt: null,
  } satisfies WaitingInput;
}

describe("decidePlacement", () => {
  it("places a person's input first and automated input after it", () => {
    const decided = decidePlacement({
      inputs: [input("parent", PARENT, T0), input("person", PERSON, T0 + 1)],
      storedParent: PARENT_ID,
      stoppedAtMs: undefined,
      nowMs: T0 + 2,
    });

    expect(decided).toEqual({
      decisions: new Map([
        ["parent", { kind: "place", rank: 1 }],
        ["person", { kind: "place", rank: 0 }],
      ]),
      carry: [],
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
      nowMs: T0 + 1,
    });

    expect(decided).toEqual({
      decisions: new Map([
        ["other", { kind: "drop" }],
        ["unnamed", { kind: "drop" }],
      ]),
      carry: [],
    });
  });

  it("holds Events until the batching window of the oldest one ends, then places them", () => {
    const waiting = [
      input("first", EVENT, T0),
      input("second", EVENT, T0 + 10_000),
    ];
    const windowEndMs = T0 + EVENT_WAIT_MS;

    const during = decidePlacement({
      inputs: waiting,
      stoppedAtMs: undefined,
      nowMs: T0 + 20_000,
    });
    const after = decidePlacement({
      inputs: waiting,
      stoppedAtMs: undefined,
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
      nowMs: T0 + 60_000,
    });

    expect(decided.decisions).toEqual(
      new Map([["late", { kind: "hold", until: T0 + 60_000 + EVENT_WAIT_MS }]]),
    );
  });

  it("ends the batching window by the time it is given, not the host clock", () => {
    // The host clock lags the database's, which set `receivedAt`.
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    try {
      const decided = decidePlacement({
        inputs: [input("event", EVENT, T0, T0)],
        stoppedAtMs: undefined,
        nowMs: T0 + EVENT_WAIT_MS,
      });

      expect(decided.decisions).toEqual(
        new Map([["event", { kind: "place", rank: 1 }]]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a person's input sent by the stop and holds Events while stopped", () => {
    const decided = decidePlacement({
      inputs: [
        input("before", PERSON, T0),
        input("event", EVENT, T0 + 2),
        input("parent", PARENT, T0 + 3),
      ],
      storedParent: PARENT_ID,
      stoppedAtMs: T0 + 1,
      nowMs: T0 + EVENT_WAIT_MS * 2,
    });

    expect(decided).toEqual({
      decisions: new Map([
        ["before", { kind: "drop" }],
        ["event", { kind: "hold" }],
        ["parent", { kind: "place", rank: 1 }],
      ]),
      carry: [],
    });
  });

  it("ends the stop for a person's input sent after it, and carries the held Events into its Turn", () => {
    const decided = decidePlacement({
      inputs: [
        input("before", PERSON, T0),
        input("event", EVENT, T0 + 2),
        input("after", PERSON, T0 + 3),
        input("latest", PERSON, T0 + 4),
      ],
      stoppedAtMs: T0 + 1,
      nowMs: T0 + 5,
    });

    expect(decided).toEqual({
      decisions: new Map([
        ["before", { kind: "drop" }],
        ["event", { kind: "hold" }],
        ["after", { kind: "place", rank: 0 }],
        ["latest", { kind: "place", rank: 0 }],
      ]),
      carry: ["event"],
      resumeAtMs: T0 + 4,
    });
  });

  it("keeps Events held after the stop until another input is placed, then carries them", () => {
    const held = { ...input("held", EVENT, T0), heldAt: new Date(T0) };
    const fresh = input("fresh", EVENT, T0 + 1);

    // A stop that ended while the person's input waited behind a Turn.
    const alone = decidePlacement({
      inputs: [held, fresh],
      stoppedAtMs: undefined,
      nowMs: T0 + 2,
    });
    const withPerson = decidePlacement({
      inputs: [held, fresh, input("person", PERSON, T0 + 2)],
      stoppedAtMs: undefined,
      nowMs: T0 + 3,
    });

    expect(alone).toEqual({
      decisions: new Map([
        ["held", { kind: "hold" }],
        ["fresh", { kind: "hold", until: T0 + 1 + EVENT_WAIT_MS }],
      ]),
      carry: [],
    });
    expect(withPerson).toEqual({
      decisions: new Map([
        ["held", { kind: "hold" }],
        ["fresh", { kind: "hold", until: T0 + 1 + EVENT_WAIT_MS }],
        ["person", { kind: "place", rank: 0 }],
      ]),
      carry: ["held"],
    });
    // A parent's message, or an Event past its window, takes them too.
    expect(
      decidePlacement({
        inputs: [held, input("parent", PARENT, T0 + 2)],
        storedParent: PARENT_ID,
        stoppedAtMs: undefined,
        nowMs: T0 + 3,
      }),
    ).toEqual({
      decisions: new Map([
        ["held", { kind: "hold" }],
        ["parent", { kind: "place", rank: 1 }],
      ]),
      carry: ["held"],
    });
    expect(
      decidePlacement({
        inputs: [held, fresh],
        stoppedAtMs: undefined,
        nowMs: T0 + 1 + EVENT_WAIT_MS,
      }),
    ).toEqual({
      decisions: new Map([
        ["held", { kind: "hold" }],
        ["fresh", { kind: "place", rank: 1 }],
      ]),
      carry: ["held"],
    });
  });
});
