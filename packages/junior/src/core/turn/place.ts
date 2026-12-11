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
 * `interrupt` joins it at its next step, `steer` joins it only when it is a
 * Turn of the input's group, `defer` waits for a Turn of its own. An
 * `interrupt` for a Turn of another group supersedes it; a `steer` waits.
 */
export type MailboxDelivery = "interrupt" | "steer" | "defer";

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
};

/**
 * What the host's rules decide for one waiting input. `place` lets it take
 * a Turn now, after the inputs of a lower `rank`. `hold` keeps it waiting
 * and wakes the Conversation at `until`, which each placement must give
 * again for the same hold: the wake's key is that time. `drop` ends it.
 */
export type PlacementDecision =
  | { kind: "place"; rank: number }
  | { kind: "hold"; until: number }
  | { kind: "drop" };

/**
 * Facts that only the host knows, as rules for waiting inputs. Core calls
 * `decide` under the Conversation lock with every waiting input in sent
 * order, the database's time, and the executor of that lock's transaction.
 */
export type PlacementRules = {
  decide(
    conversationId: string,
    inputs: WaitingInput[],
    context: Pick<EngineContext, "executor"> & { nowMs: number },
  ): Promise<{ decisions: Map<string, PlacementDecision> }>;
  /**
   * Runs once a placement that dropped or placed inputs commits, so the host
   * can clean up what it did at ingress for dropped inputs, and act on
   * placed ones in writes that the placement's rollback must not leave.
   */
  committed(
    conversationId: string,
    placement: {
      dropped: Pick<TurnInput, "payload" | "source">[];
      placed: Pick<WaitingInput, "source">[];
    },
  ): Promise<void>;
  /**
   * True when a new Turn of `input` ends `waiting`, a waiting Turn that the
   * input does not join, as when new input replaces a wait for a person.
   */
  endsWait(input: WaitingInput, waiting: OpenTurn): boolean;
};

/**
 * The rule for which Turn takes an input; the host's group key says who may
 * share one. An input joins its group's Turn that waits at a tool call, and
 * ignores other waiting Turns. An interrupt joins its group's started Turn or
 * supersedes another's. Any input joins its group's last Turn of its kind
 * until that Turn starts, else needs a new Turn.
 */
function assignTurn(
  input: { groupKey: string; delivery: MailboxDelivery },
  openTurns: OpenTurn[],
):
  | { join: Turn }
  | { create: { priority: number; ahead?: true }; supersede?: Turn } {
  const sameGroup = (turn: OpenTurn) => turn.groupKey === input.groupKey;
  const waiting = openTurns.find(
    (turn) => turn.waitKind === "tool_call" && sameGroup(turn),
  );
  if (waiting) {
    return { join: waiting };
  }
  const live = openTurns.filter((turn) => turn.state !== "waiting");
  const started = live.find((turn) => turn.started);
  if (input.delivery !== "defer" && started) {
    // A Turn that waited can be started and queue behind the running Turn.
    const own = live.find((turn) => turn.started && sameGroup(turn));
    if (own) {
      return { join: own };
    }
    if (input.delivery === "interrupt") {
      return {
        create: { priority: TURN_PRIORITY.supersede },
        supersede: started,
      };
    }
  }
  // A Turn takes interrupts or deferred input, not both, and waiting
  // interrupts run first.
  const interrupt = input.delivery !== "defer";
  // An interrupt's Turn can go ahead of Turns of deferred input, so the
  // last Turn of its kind need not be the last in line.
  const last = interrupt
    ? [...live].reverse().find((turn) => turn.interrupt)
    : live.at(-1);
  if (
    last &&
    !last.started &&
    sameGroup(last) &&
    last.interrupt === interrupt
  ) {
    return { join: last };
  }
  // With no Turn started, it goes ahead of Turns of deferred input only.
  if (
    interrupt &&
    !started &&
    live.length > 0 &&
    live.every((turn) => !turn.interrupt)
  ) {
    return { create: { priority: TURN_PRIORITY.supersede, ahead: true } };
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
      /** The waiting Turns that the new Turn ends. */
      endWaits?: string[];
    };

/** What a placement writes, from `planPlacement`. */
export type PlacementPlan = {
  drop: string[];
  /** The earliest `until` of a hold, in epoch ms. */
  wakeAtMs?: number;
  steps: PlacementStep[];
  /** Waiting Turns that an input joined, which queue again. */
  resume?: string[];
};

const NEW_TURN_PREFIX = "new:";

// Interrupts go before steers, so a steer that must wait, or that joins a
// Turn, never comes before an interrupt that would supersede that Turn.
const DELIVERY_ORDER: Record<MailboxDelivery, number> = {
  interrupt: 0,
  steer: 1,
  defer: 2,
};

/** True for the id that a plan gives a Turn it creates. */
export function isPlannedNewTurn(turn: PlannedTurn): boolean {
  return turn.startsWith(NEW_TURN_PREFIX);
}

/**
 * Plans a placement. Inputs to place go interrupts first, then steers, then
 * by rank, then in sent order, each to the Turn that `assignTurn` picks. An
 * input that needs a new Turn while a Turn that does not wait is open, and
 * does not supersede it, stops the walk: it and every later input wait. A
 * new Turn ends each waiting Turn that `endsWait` names for its input.
 */
export function planPlacement({
  inputs,
  decisions,
  openTurns,
  endsWait,
}: {
  inputs: WaitingInput[];
  decisions: Map<string, PlacementDecision>;
  openTurns: OpenTurn[];
  endsWait: PlacementRules["endsWait"];
}): PlacementPlan {
  const decided = inputs.map((input, sentOrder) => {
    const decision = decisions.get(input.inputId);
    if (!decision) {
      throw new Error(`No placement decision for input ${input.inputId}`);
    }
    return { input, decision, sentOrder };
  });
  const toPlace = decided
    .filter((entry) => entry.decision.kind === "place")
    .sort(
      (a, b) =>
        DELIVERY_ORDER[a.input.delivery] - DELIVERY_ORDER[b.input.delivery] ||
        rankOf(a.decision) - rankOf(b.decision) ||
        a.sentOrder - b.sentOrder,
    );
  let turns = [...openTurns];
  const steps: PlacementStep[] = [];
  const resume = new Set<string>();
  for (const { input } of toPlace) {
    const choice = assignTurn(input, turns);
    if ("join" in choice) {
      steps.push({ inputId: input.inputId, join: choice.join.turnId });
      if (choice.join.state === "waiting") {
        resume.add(choice.join.turnId);
      }
      continue;
    }
    if (
      !choice.supersede &&
      !choice.create.ahead &&
      turns.some((turn) => turn.state !== "waiting")
    ) {
      break;
    }
    const created: OpenTurn = {
      turnId: `${NEW_TURN_PREFIX}${steps.length}`,
      state: "queued",
      groupKey: input.groupKey,
      source: input.source,
      started: false,
      waitKind: null,
      interrupt: input.delivery !== "defer",
    };
    const endWaits = turns.filter(
      (turn) =>
        turn.state === "waiting" &&
        !resume.has(turn.turnId) &&
        endsWait(input, turn),
    );
    steps.push({
      inputId: input.inputId,
      create: created.turnId,
      priority: choice.create.priority,
      supersede: choice.supersede?.turnId,
      ...(endWaits.length > 0
        ? { endWaits: endWaits.map((turn) => turn.turnId) }
        : undefined),
    });
    // As `findOpenTurns` would read them: a supersede or an interrupt that
    // goes ahead runs first, and a superseded or ended Turn takes no more
    // inputs.
    const left = turns.filter(
      (turn) => turn !== choice.supersede && !endWaits.includes(turn),
    );
    turns =
      choice.supersede || choice.create.ahead
        ? [created, ...left]
        : [...left, created];
  }
  const holdUntil = decided.flatMap(({ decision }) =>
    decision.kind === "hold" ? [decision.until] : [],
  );
  const plan: PlacementPlan = {
    drop: decided
      .filter((entry) => entry.decision.kind === "drop")
      .map((entry) => entry.input.inputId),
    steps,
  };
  if (resume.size > 0) {
    plan.resume = [...resume];
  }
  if (holdUntil.length > 0) {
    plan.wakeAtMs = Math.min(...holdUntil);
  }
  return plan;
}

function rankOf(decision: PlacementDecision): number {
  return decision.kind === "place" ? decision.rank : 0;
}
