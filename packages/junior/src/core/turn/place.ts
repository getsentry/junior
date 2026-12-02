// Decides where a Conversation's waiting inputs go, with no writes, so the
// order rules have unit tests. The host's rules say which inputs wait, drop
// or run, and core owns the order and which Turn takes each input. Within one
// rank, sent order is strict: when A1 B1 A2 wait and B1 must wait for A1's
// Turn, A2 waits too, so A2 never runs before B1.
import type { EngineContext } from "@/core/engine-context";
import type { TurnInput } from "@/core/turn/inbox";
import { type OpenTurn, type Turn, TURN_PRIORITY } from "@/core/turn/state";
import type { TurnSource } from "@/db/schema/turn-inbox";

/**
 * How an input treats a Turn that is running when the input is placed:
 * `interrupt` joins it at its next step, `defer` waits for a Turn of its own.
 */
export type MailboxDelivery = "interrupt" | "defer";

/** An input that no Turn has taken yet, as placement reads it. */
export type WaitingInput = {
  inputId: string;
  groupKey: string;
  delivery: MailboxDelivery;
  /** Where the input came from. Core passes it to the host's rules only. */
  source: TurnSource;
  sentAt: Date;
  /** When the scheduler wrote the input. */
  receivedAt: Date;
  /** When the rules first held the input with no `until`, or null. */
  heldAt: Date | null;
};

/**
 * What the host's rules decide for one waiting input. `place` lets it take
 * a Turn now, after the inputs of a lower `rank`. `hold` keeps it waiting.
 * A hold with `until` wakes the Conversation then and stays visible to the
 * sweep; a hold with no `until` marks the input held. `drop` ends it.
 */
export type PlacementDecision =
  | { kind: "place"; rank?: number }
  | { kind: "hold"; until?: number }
  | { kind: "drop" };

/**
 * Facts that only the host knows, such as a stop or an Event batching
 * window. Core calls `decide` under the Conversation lock with every waiting
 * input in sent order, the database's time, and the executor of that lock's
 * transaction. `carry` inputs join the Turn of the first input this
 * placement places, whatever their group key, so that Turn reads them first.
 */
export type PlacementRules = {
  decide(
    conversationId: string,
    inputs: WaitingInput[],
    context: Pick<EngineContext, "executor"> & { nowMs: number },
  ): Promise<{
    decisions: Map<string, PlacementDecision>;
    carry?: string[] | undefined;
  }>;
  /**
   * Runs once the inputs that `decide` dropped are committed as dropped, so
   * the host can clean up what it did for them at ingress.
   */
  dropped?(inputs: Pick<TurnInput, "payload" | "source">[]): Promise<void>;
};

/**
 * The rule for which Turn takes an input. The group key, set by the host,
 * says who may share a Turn. An input joins a waiting Turn of its group and
 * wakes it; other inputs ignore waiting Turns. An interrupt joins a started
 * Turn of its group or supersedes the started Turn of another. Any input joins
 * the last Turn in line of its group until it starts, else needs a new Turn.
 */
function assignTurn(
  input: { groupKey: string; delivery: MailboxDelivery },
  openTurns: OpenTurn[],
): { join: Turn } | { create: { priority: number }; supersede?: Turn } {
  const sameGroup = (turn: OpenTurn) => turn.groupKey === input.groupKey;
  const waiting = openTurns.find(
    (turn) => turn.state === "waiting" && sameGroup(turn),
  );
  if (waiting) {
    return { join: waiting };
  }
  const live = openTurns.filter((turn) => turn.state !== "waiting");
  const started = live.find((turn) => turn.started);
  if (input.delivery === "interrupt" && started) {
    // A Turn that waited can be started and queue behind the running Turn.
    const own = live.find((turn) => turn.started && sameGroup(turn));
    return own
      ? { join: own }
      : { create: { priority: TURN_PRIORITY.supersede }, supersede: started };
  }
  const last = live.at(-1);
  if (last && !last.started && sameGroup(last)) {
    return { join: last };
  }
  return { create: { priority: TURN_PRIORITY.normal } };
}

/**
 * The Turn that a placement step puts its input in: an open Turn, or `new:<n>`
 * for the Turn that an earlier step of the same plan creates.
 */
type PlannedTurn = string;

/** One input that takes a Turn, in the order the writer applies them. */
type PlacementStep =
  | { inputId: string; join: PlannedTurn }
  | {
      inputId: string;
      create: PlannedTurn;
      priority: number;
      /** The started Turn that the new Turn supersedes. */
      supersede?: string | undefined;
    };

function isUntimedHold(decision: PlacementDecision): boolean {
  return decision.kind === "hold" && decision.until === undefined;
}

/** What a placement writes, from `planPlacement`. */
export type PlacementPlan = {
  drop: string[];
  /** Inputs held with no `until`. They keep the time first held. */
  hold: string[];
  /** Held inputs that the rules now place or hold only until a time. */
  unhold: string[];
  /** The earliest `until` of a hold, in epoch ms. */
  wakeAtMs?: number;
  steps: PlacementStep[];
  /** Inputs that join the first step's Turn, under its group key. */
  carry?: { inputIds: string[]; turn: PlannedTurn; groupKey: string };
  /** Waiting Turns that an input joined, which queue again. */
  resume?: string[];
};

const NEW_TURN_PREFIX = "new:";

/** True for the id that a plan gives a Turn it creates. */
export function isPlannedNewTurn(turn: PlannedTurn): boolean {
  return turn.startsWith(NEW_TURN_PREFIX);
}

/**
 * Plans a placement. Inputs come in sent order. The inputs to place go
 * interrupts first, then by rank, then in sent order, and each takes the
 * Turn that `assignTurn` picks. An input that needs a new Turn while a Turn
 * that does not wait is open, and does not supersede it, stops the walk: it
 * and every later input wait for the Turns ahead.
 */
export function planPlacement({
  inputs,
  decisions,
  carry = [],
  openTurns,
}: {
  inputs: WaitingInput[];
  decisions: Map<string, PlacementDecision>;
  carry?: string[] | undefined;
  openTurns: OpenTurn[];
}): PlacementPlan {
  const decided = inputs.map((input, sentOrder) => {
    const decision = decisions.get(input.inputId);
    if (!decision) {
      throw new Error(`No placement decision for input ${input.inputId}`);
    }
    return { input, decision, sentOrder };
  });
  const carried = new Set(carry);
  const toPlace = decided
    .filter(
      (entry) =>
        entry.decision.kind === "place" && !carried.has(entry.input.inputId),
    )
    .sort(
      (a, b) =>
        Number(b.input.delivery === "interrupt") -
          Number(a.input.delivery === "interrupt") ||
        rankOf(a.decision) - rankOf(b.decision) ||
        a.sentOrder - b.sentOrder,
    );
  let turns = [...openTurns];
  const steps: PlacementStep[] = [];
  const resume = new Set<string>();
  const groupOf = new Map(turns.map((turn) => [turn.turnId, turn.groupKey]));
  for (const { input } of toPlace) {
    const choice = assignTurn(input, turns);
    if ("join" in choice) {
      steps.push({ inputId: input.inputId, join: choice.join.turnId });
      if (choice.join.state === "waiting") {
        resume.add(choice.join.turnId);
      }
      continue;
    }
    if (!choice.supersede && turns.some((turn) => turn.state !== "waiting")) {
      break;
    }
    const created: OpenTurn = {
      turnId: `${NEW_TURN_PREFIX}${steps.length}`,
      state: "queued",
      groupKey: input.groupKey,
      started: false,
    };
    groupOf.set(created.turnId, created.groupKey);
    steps.push({
      inputId: input.inputId,
      create: created.turnId,
      priority: choice.create.priority,
      supersede: choice.supersede?.turnId,
    });
    // As `findOpenTurns` would read them: a supersede runs first, and the
    // Turn it superseded takes no more inputs.
    turns = choice.supersede
      ? [created, ...turns.filter((turn) => turn !== choice.supersede)]
      : [...turns, created];
  }
  const [first] = steps;
  const target = first && ("join" in first ? first.join : first.create);
  const joined = target
    ? decided.filter((entry) => carried.has(entry.input.inputId))
    : [];
  const joinedIds = new Set(joined.map((entry) => entry.input.inputId));
  const rest = decided.filter((entry) => !joinedIds.has(entry.input.inputId));
  const holdUntil = rest.flatMap(({ decision }) =>
    decision.kind === "hold" && decision.until !== undefined
      ? [decision.until]
      : [],
  );
  const plan: PlacementPlan = {
    drop: idsOf(rest, (entry) => entry.decision.kind === "drop"),
    hold: idsOf(rest, (entry) => isUntimedHold(entry.decision)),
    unhold: idsOf(
      rest,
      (entry) =>
        entry.input.heldAt !== null &&
        entry.decision.kind !== "drop" &&
        !isUntimedHold(entry.decision),
    ),
    steps,
  };
  if (resume.size > 0) {
    plan.resume = [...resume];
  }
  if (holdUntil.length > 0) {
    plan.wakeAtMs = Math.min(...holdUntil);
  }
  if (target && joined.length > 0) {
    plan.carry = {
      inputIds: joined.map((entry) => entry.input.inputId),
      turn: target,
      groupKey: groupOf.get(target)!,
    };
  }
  return plan;
}

function rankOf(decision: PlacementDecision): number {
  return decision.kind === "place" ? (decision.rank ?? 0) : 0;
}

function idsOf<T extends { input: WaitingInput }>(
  entries: T[],
  keep: (entry: T) => boolean,
): string[] {
  return entries.filter(keep).map((entry) => entry.input.inputId);
}
