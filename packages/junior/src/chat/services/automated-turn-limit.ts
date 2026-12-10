/**
 * Rate-limits one Conversation's automated Turns in a sliding window, to stop
 * a runaway loop. At the limit, the Turn that reached it holds the
 * Conversation's automated input (`conversations/automated-turn-limit.ts`).
 * A finished user Turn clears the count.
 */
import type { AppContext } from "@/app/context-types";
import type { Source } from "@sentry/junior-plugin-api";
import type { Lock, StateAdapter } from "chat";
import * as z from "zod";
import { JUNIOR_THREAD_STATE_TTL_MS } from "@/chat/state/ttl";

/** The automated-Turn budget: at most `maxTurns` in any `windowMs`. */
export interface AutomatedTurnLimit {
  maxTurns: number;
  windowMs: number;
}

const AUTOMATED_TURN_LIMIT_PREFIX = "junior:automated_turn_limit:v1";
const AUTOMATED_TURN_LIMIT_LOCK_TTL_MS = 5_000;
const AUTOMATED_TURN_LIMIT_LOCK_WAIT_MS = 2_000;
const AUTOMATED_TURN_LIMIT_LOCK_RETRY_MS = 25;

const timeMsSchema = z.number().finite().nonnegative();

/**
 * When one Conversation's latest automated Turns ended, at most the limit's
 * count of them. A stored count from before the sliding window, also of the
 * old pause, reads as Turns that all ended at its last update.
 */
const automatedTurnLimitStateSchema = z.union([
  z.object({ turnEndedAtMs: z.array(timeMsSchema) }),
  z
    .object({
      consecutiveAutomatedTurns: z.number().int().nonnegative(),
      updatedAtMs: timeMsSchema,
    })
    .transform((old) => ({
      turnEndedAtMs: Array.from<number>({
        length: old.consecutiveAutomatedTurns,
      }).fill(old.updatedAtMs),
    })),
]);

type AutomatedTurnLimitState = z.output<typeof automatedTurnLimitStateSchema>;

export type AutomatedTurnLimitUpdate = {
  /** Automated Turns that ended in the window, this one included. */
  automatedTurns: number;
  /** True when this Turn reached or passed the limit. */
  reached: boolean;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

function conversationKey(conversationId: string): string {
  return `${AUTOMATED_TURN_LIMIT_PREFIX}:conversation:${conversationId}`;
}

function lockKey(key: string): string {
  return `${key}:lock`;
}

function parseState(value: unknown): AutomatedTurnLimitState | undefined {
  const parsed = automatedTurnLimitStateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

async function acquireConversationLock(
  state: StateAdapter,
  key: string,
  waitDeadlineMs = Date.now() + AUTOMATED_TURN_LIMIT_LOCK_WAIT_MS,
): Promise<Lock> {
  /* oxlint-disable no-await-in-loop -- Poll the lock until it is free or the wait ends. */
  while (true) {
    const lock = await state.acquireLock(
      lockKey(key),
      AUTOMATED_TURN_LIMIT_LOCK_TTL_MS,
    );
    if (lock) {
      return lock;
    }
    if (Date.now() >= waitDeadlineMs) {
      throw new Error(`Could not acquire automated turn limit lock for ${key}`);
    }
    await sleep(AUTOMATED_TURN_LIMIT_LOCK_RETRY_MS);
  }
  /* oxlint-enable no-await-in-loop */
}

async function withConversationLock<T>(
  state: StateAdapter,
  key: string,
  callback: () => Promise<T>,
): Promise<T> {
  const lock = await acquireConversationLock(state, key);
  try {
    return await callback();
  } finally {
    await state.releaseLock(lock);
  }
}

/**
 * True when this Source starts an automated Turn rather than a user Turn. A
 * parent agent's task clears the count, as a person's Message does.
 */
export function isAutomatedTurnSource(source: Source | undefined): boolean {
  if (!source) {
    return false;
  }
  return (
    source.kind === "event" ||
    source.kind === "event_automation" ||
    source.kind === "scheduled_automation" ||
    source.kind === "plugin_dispatch"
  );
}

/** Read how many automated Turns one Conversation has stored. */
export async function getAutomatedTurnLimitState(
  app: Pick<AppContext, "state">,
  args: {
    conversationId: string;
    state?: StateAdapter;
  },
): Promise<{ automatedTurns: number }> {
  const state = args.state ?? app.state;
  await state.connect();
  const stored = parseState(
    await state.get(conversationKey(args.conversationId)),
  );
  return { automatedTurns: stored?.turnEndedAtMs.length ?? 0 };
}

/**
 * Count one finished automated Turn toward the limit: the automated Turns
 * that ended in the last `windowMs`, this one included.
 */
export async function countAutomatedTurn(
  app: Pick<AppContext, "state">,
  args: {
    conversationId: string;
    limit: AutomatedTurnLimit;
    nowMs?: number;
    state?: StateAdapter | undefined;
  },
): Promise<AutomatedTurnLimitUpdate> {
  const { maxTurns, windowMs } = args.limit;
  if (maxTurns < 1) {
    throw new Error("Automated turn limit must be at least 1");
  }
  const state = args.state ?? app.state;
  await state.connect();
  const nowMs = args.nowMs ?? Date.now();
  const key = conversationKey(args.conversationId);
  return await withConversationLock(state, key, async () => {
    const earlier = parseState(await state.get(key))?.turnEndedAtMs ?? [];
    // The limit needs only the latest `maxTurns` Turns in the window.
    const turnEndedAtMs = [
      ...earlier.filter((endedAtMs) => nowMs - endedAtMs < windowMs),
      nowMs,
    ].slice(-maxTurns);
    const stored: AutomatedTurnLimitState = { turnEndedAtMs };
    await state.set(key, stored, JUNIOR_THREAD_STATE_TTL_MS);
    return {
      automatedTurns: turnEndedAtMs.length,
      // Each Turn while the window stays full holds again, as the Turn that
      // reached the limit did.
      reached: turnEndedAtMs.length >= maxTurns,
    };
  });
}

/** Clear the automated-turn count after a user-owned Turn. */
export async function resetAutomatedTurnLimit(
  app: Pick<AppContext, "state">,
  args: {
    conversationId: string;
    nowMs?: number;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  const state = args.state ?? app.state;
  await state.connect();
  const key = conversationKey(args.conversationId);
  await withConversationLock(state, key, async () => {
    await state.delete(key);
  });
}

/**
 * Count one finished Turn against the app's automated-Turn budget. An
 * automated Turn counts on the Conversation, and a user Turn clears the count.
 */
export async function recordFinishedTurnForAutomatedLimit(
  app: Pick<AppContext, "config" | "state">,
  args: {
    conversationId: string;
    nowMs?: number;
    source?: Source;
    state?: StateAdapter;
  },
): Promise<AutomatedTurnLimitUpdate | undefined> {
  const nowMs = args.nowMs ?? Date.now();
  if (isAutomatedTurnSource(args.source)) {
    return await countAutomatedTurn(app, {
      conversationId: args.conversationId,
      limit: app.config.bot.automatedTurnLimit,
      nowMs,
      state: args.state,
    });
  }

  await resetAutomatedTurnLimit(app, {
    conversationId: args.conversationId,
    nowMs,
    state: args.state,
  });
  return undefined;
}
