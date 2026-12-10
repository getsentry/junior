import { describe, expect, it } from "vitest";
import {
  planPlacement,
  type PlacementDecision,
  type WaitingInput,
} from "@/core/turn/place";
import type { OpenTurn } from "@/core/turn/state";

const SOURCE = {
  kind: "local",
  visibility: "private",
  conversationId: "local:conversation-1",
} as const;

// Inputs in sent order, as placement reads them.
function inputs(
  ...specs: Array<[id: string, group: string, delivery?: "interrupt" | "steer"]>
): WaitingInput[] {
  return specs.map(([inputId, groupKey, delivery], index) => ({
    inputId,
    groupKey,
    delivery: delivery ?? "defer",
    source: SOURCE,
    sentAt: new Date(Date.UTC(2026, 10, 28, 8, 0, index)),
    receivedAt: new Date(Date.UTC(2026, 10, 28, 8, 0, index)),
  }));
}

function placeAll(
  waiting: WaitingInput[],
  ranks: Record<string, number> = {},
): Map<string, PlacementDecision> {
  return new Map(
    waiting.map((input) => [
      input.inputId,
      { kind: "place", rank: ranks[input.inputId] ?? 0 },
    ]),
  );
}

function turn(turnId: string, groupKey: string, started: boolean): OpenTurn {
  return {
    turnId,
    state: started ? "running" : "queued",
    groupKey,
    source: SOURCE,
    started,
    waitKind: null,
    interrupt: false,
  };
}

// Plans with host rules that let no input end a waiting Turn.
const planOf = (args: Omit<Parameters<typeof planPlacement>[0], "endsWait">) =>
  planPlacement({ endsWait: () => false, ...args });

describe("planPlacement", () => {
  it("keeps sent order within a rank: A1 B1 A2 stops at B1, so A2 does not join A1's Turn", () => {
    const waiting = inputs(["a1", "A"], ["b1", "B"], ["a2", "A"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [],
    });

    expect(plan.steps).toEqual([
      { inputId: "a1", create: "new:0", priority: 1 },
    ]);
  });

  it("joins inputs of one group to the new Turn until another group needs a Turn", () => {
    const waiting = inputs(["a1", "A"], ["a2", "A"], ["b1", "B"], ["a3", "A"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [],
    });

    expect(plan.steps).toEqual([
      { inputId: "a1", create: "new:0", priority: 1 },
      { inputId: "a2", join: "new:0" },
    ]);
  });

  it("waits behind an open Turn that it cannot join", () => {
    const waiting = inputs(["b1", "B"], ["a1", "A"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", true)],
    });

    // a1 could join no Turn either: a deferred input never joins a started
    // Turn, and the walk stopped at b1.
    expect(plan.steps).toEqual([]);
  });

  it("places an interrupt before a deferred input sent earlier", () => {
    const waiting = inputs(["b1", "B"], ["a1", "A", "interrupt"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [],
    });

    expect(plan.steps).toEqual([
      { inputId: "a1", create: "new:0", priority: 1 },
    ]);
  });

  it("places a lower rank first, such as a person's input before an Event sent earlier", () => {
    const waiting = inputs(["event", "E"], ["person", "P"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting, { event: 1, person: 0 }),
      openTurns: [],
    });

    expect(plan.steps).toEqual([
      { inputId: "person", create: "new:0", priority: 1 },
    ]);
  });

  it("joins an interrupt to the started Turn of its group", () => {
    const waiting = inputs(["a2", "A", "interrupt"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", true)],
    });

    expect(plan.steps).toEqual([{ inputId: "a2", join: "turn-a" }]);
  });

  it("supersedes the started Turn for another group's interrupt, and keeps later deferred input of that group out of the new Turn", () => {
    const waiting = inputs(["b1", "B", "interrupt"], ["b2", "B"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", true)],
    });

    expect(plan.steps).toEqual([
      { inputId: "b1", create: "new:0", priority: 0, supersede: "turn-a" },
    ]);
  });

  it("joins a steer to the started Turn of its group, and waits behind another group's", () => {
    const waiting = inputs(["a2", "A", "steer"], ["b1", "B", "steer"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", true)],
    });

    expect(plan.steps).toEqual([{ inputId: "a2", join: "turn-a" }]);
  });

  it("places a later interrupt before an earlier steer that must wait", () => {
    const waiting = inputs(["b1", "B", "steer"], ["c1", "C", "interrupt"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", true)],
    });

    expect(plan.steps).toEqual([
      {
        inputId: "c1",
        create: "new:0",
        priority: expect.any(Number),
        supersede: "turn-a",
      },
    ]);
  });

  it("does not join a steer to a Turn that a later interrupt supersedes", () => {
    const waiting = inputs(["a2", "A", "steer"], ["c1", "C", "interrupt"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", true)],
    });

    expect(plan.steps.map((step) => step.inputId)).toEqual(["c1"]);
  });

  it("puts an interrupt ahead of a queued Turn of deferred input, and later deferred input in that Turn", () => {
    const waiting = inputs(["a2", "A", "interrupt"], ["a3", "A"]);

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", false)],
    });

    expect(plan.steps).toEqual([
      { inputId: "a2", create: "new:0", priority: 0 },
      { inputId: "a3", join: "turn-a" },
    ]);
  });

  it("puts later interrupts of the same group in the Turn that went ahead of deferred input", () => {
    const waiting = inputs(
      ["a2", "A", "interrupt"],
      ["a3", "A", "interrupt"],
      ["a4", "A", "steer"],
    );

    const plan = planOf({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", false)],
    });

    expect(plan.steps).toEqual([
      { inputId: "a2", create: "new:0", priority: 0 },
      { inputId: "a3", join: "new:0" },
      { inputId: "a4", join: "new:0" },
    ]);
  });

  it("drops and holds as the rules decide, and wakes at the earliest hold", () => {
    const waiting = inputs(
      ["gone", "A"],
      ["later", "B"],
      ["timed", "B"],
      ["soon", "B"],
    );

    const plan = planOf({
      inputs: waiting,
      decisions: new Map<string, PlacementDecision>([
        ["gone", { kind: "drop" }],
        ["later", { kind: "hold", until: 3_000 }],
        ["timed", { kind: "hold", until: 2_000 }],
        ["soon", { kind: "place", rank: 0 }],
      ]),
      openTurns: [],
    });

    expect(plan).toEqual({
      drop: ["gone"],
      wakeAtMs: 2_000,
      steps: [{ inputId: "soon", create: "new:0", priority: 1 }],
    });
  });

  it("ends the waiting Turns that the rules name when an input takes a new Turn", () => {
    const waiting = inputs(["b1", "B"], ["b2", "B"]);
    const waits = (turnId: string, groupKey: string): OpenTurn => ({
      ...turn(turnId, groupKey, true),
      state: "waiting",
      waitKind: "tool_call",
    });

    const plan = planPlacement({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [waits("turn-a", "A"), waits("turn-c", "C")],
      endsWait: (_input, turn) => turn.turnId === "turn-a",
    });

    expect(plan.steps).toEqual([
      { inputId: "b1", create: "new:0", priority: 1, endWaits: ["turn-a"] },
      { inputId: "b2", join: "new:0" },
    ]);
  });

  it("throws for an input the rules did not decide", () => {
    const waiting = inputs(["a1", "A"]);

    expect(() =>
      planOf({ inputs: waiting, decisions: new Map(), openTurns: [] }),
    ).toThrow("No placement decision for input a1");
  });
});
