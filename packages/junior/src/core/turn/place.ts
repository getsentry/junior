import type { EngineContext } from "@/core/engine-context";
import type { TurnInput } from "@/core/turn/inbox";
import { type OpenTurn, type Turn, TURN_PRIORITY } from "@/core/turn/state";
import type { TurnSource } from "@/db/schema/turn-inbox";

export type MailboxDelivery = "interrupt" | "steer" | "defer";

export type WaitingInput = {
  inputId: string;
  groupKey: string;
  delivery: MailboxDelivery;
  source: TurnSource;
  sentAt: Date;
  receivedAt: Date;
};

export type PlacementDecision =
  | { kind: "place"; rank: number }
  | { kind: "hold"; until: number }
  | { kind: "drop" };

export type PlacementRules = {
  decide(
    threadId: string,
    inputs: WaitingInput[],
    context: Pick<EngineContext, "executor"> & {
      nowMs: number;
      openTurns: readonly OpenTurn[];
    },
  ): Promise<{ decisions: Map<string, PlacementDecision> }>;
  committed(
    threadId: string,
    placement: {
      dropped: Pick<TurnInput, "payload" | "source">[];
      placed: Pick<WaitingInput, "source">[];
    },
  ): Promise<void>;
  endsWait(input: WaitingInput, waiting: OpenTurn): boolean;
};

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
  const interrupt = input.delivery !== "defer";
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

type PlannedTurn = string;

type PlacementStep =
  | { inputId: string; join: PlannedTurn }
  | {
      inputId: string;
      create: PlannedTurn;
      priority: number;
      supersede?: string | undefined;
      endWaits?: string[];
    };

export type PlacementPlan = {
  drop: string[];
  wakeAtMs?: number;
  steps: PlacementStep[];
  resume?: string[];
};

const NEW_TURN_PREFIX = "new:";

const DELIVERY_ORDER: Record<MailboxDelivery, number> = {
  interrupt: 0,
  steer: 1,
  defer: 2,
};

export function isPlannedNewTurn(turn: PlannedTurn): boolean {
  return turn.startsWith(NEW_TURN_PREFIX);
}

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
