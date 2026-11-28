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
  ...specs: Array<[id: string, group: string, delivery?: "interrupt"]>
): WaitingInput[] {
  return specs.map(([inputId, groupKey, delivery], index) => ({
    inputId,
    groupKey,
    delivery: delivery ?? "defer",
    source: SOURCE,
    sentAt: new Date(Date.UTC(2026, 10, 28, 8, 0, index)),
    receivedAt: new Date(Date.UTC(2026, 10, 28, 8, 0, index)),
    heldAt: null,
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
  return { turnId, state: started ? "running" : "queued", groupKey, started };
}

describe("planPlacement", () => {
  it("keeps sent order within a rank: A1 B1 A2 stops at B1, so A2 does not join A1's Turn", () => {
    const waiting = inputs(["a1", "A"], ["b1", "B"], ["a2", "A"]);

    const plan = planPlacement({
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

    const plan = planPlacement({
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

    const plan = planPlacement({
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

    const plan = planPlacement({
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

    const plan = planPlacement({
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

    const plan = planPlacement({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", true)],
    });

    expect(plan.steps).toEqual([{ inputId: "a2", join: "turn-a" }]);
  });

  it("supersedes the started Turn for another group's interrupt, and joins later input of that group to the new Turn", () => {
    const waiting = inputs(["b1", "B", "interrupt"], ["b2", "B"]);

    const plan = planPlacement({
      inputs: waiting,
      decisions: placeAll(waiting),
      openTurns: [turn("turn-a", "A", true)],
    });

    expect(plan.steps).toEqual([
      { inputId: "b1", create: "new:0", priority: 0, supersede: "turn-a" },
      { inputId: "b2", join: "new:0" },
    ]);
  });

  it("drops, holds and unholds as the rules decide, and wakes at the earliest hold", () => {
    const waiting = inputs(
      ["gone", "A"],
      ["stopped", "B"],
      ["later", "B"],
      ["timed", "B"],
      ["soon", "B"],
    );
    const heldAt = new Date();

    const plan = planPlacement({
      inputs: [
        waiting[0]!,
        waiting[1]!,
        waiting[2]!,
        { ...waiting[3]!, heldAt },
        { ...waiting[4]!, heldAt },
      ],
      decisions: new Map<string, PlacementDecision>([
        ["gone", { kind: "drop" }],
        ["stopped", { kind: "hold" }],
        ["later", { kind: "hold", until: 3_000 }],
        ["timed", { kind: "hold", until: 2_000 }],
        ["soon", { kind: "place" }],
      ]),
      openTurns: [],
    });

    // Only a hold with no `until` marks the input held, so a timed hold
    // stays visible to the sweep if its wake is lost.
    expect(plan).toEqual({
      drop: ["gone"],
      hold: ["stopped"],
      unhold: ["timed", "soon"],
      wakeAtMs: 2_000,
      steps: [{ inputId: "soon", create: "new:0", priority: 1 }],
    });
  });

  it("joins carried inputs to the Turn of the first placed input, under its group key", () => {
    const waiting = inputs(["event", "E"], ["person", "P"]);
    const held = { ...waiting[0]!, heldAt: new Date() };

    const plan = planPlacement({
      inputs: [held, waiting[1]!],
      decisions: placeAll(waiting, { event: 1 }),
      carry: ["event"],
      openTurns: [],
    });

    expect(plan).toMatchObject({
      unhold: [],
      steps: [{ inputId: "person", create: "new:0", priority: 1 }],
      carry: { inputIds: ["event"], turn: "new:0", groupKey: "P" },
    });
  });

  it("leaves carried inputs to their decisions when no input is placed", () => {
    const waiting = inputs(["event", "E"], ["person", "P"]);

    const plan = planPlacement({
      inputs: waiting,
      decisions: new Map<string, PlacementDecision>([
        ["event", { kind: "hold" }],
        ["person", { kind: "drop" }],
      ]),
      carry: ["event"],
      openTurns: [],
    });

    expect(plan).toEqual({
      drop: ["person"],
      hold: ["event"],
      unhold: [],
      steps: [],
    });
  });

  it("throws for an input the rules did not decide", () => {
    const waiting = inputs(["a1", "A"]);

    expect(() =>
      planPlacement({ inputs: waiting, decisions: new Map(), openTurns: [] }),
    ).toThrow("No placement decision for input a1");
  });
});
