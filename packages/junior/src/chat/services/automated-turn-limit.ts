import type { AppContext } from "@/app/context-types";
import type { Source } from "@sentry/junior-plugin-api";
import type { Lock, StateAdapter } from "chat";
import * as z from "zod";
import { JUNIOR_THREAD_STATE_TTL_MS } from "@/chat/state/ttl";

export interface AutomatedTurnLimit {
  maxTurns: number;
  windowMs: number;
}

const AUTOMATED_TURN_LIMIT_PREFIX = "junior:automated_turn_limit:v1";
const AUTOMATED_TURN_LIMIT_LOCK_TTL_MS = 5_000;
const AUTOMATED_TURN_LIMIT_LOCK_WAIT_MS = 2_000;
const AUTOMATED_TURN_LIMIT_LOCK_RETRY_MS = 25;

const timeMsSchema = z.number().finite().nonnegative();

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
  automatedTurns: number;
  reached: boolean;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

function threadKey(conversationId: string): string {
  return `${AUTOMATED_TURN_LIMIT_PREFIX}:conversation:${conversationId}`;
}

function lockKey(key: string): string {
  return `${key}:lock`;
}

function parseState(value: unknown): AutomatedTurnLimitState | undefined {
  const parsed = automatedTurnLimitStateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

async function acquireThreadLock(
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

async function withThreadLock<T>(
  state: StateAdapter,
  key: string,
  callback: () => Promise<T>,
): Promise<T> {
  const lock = await acquireThreadLock(state, key);
  try {
    return await callback();
  } finally {
    await state.releaseLock(lock);
  }
}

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

export async function getAutomatedTurnLimitState(
  app: Pick<AppContext, "state">,
  args: {
    conversationId: string;
    state?: StateAdapter;
  },
): Promise<{ automatedTurns: number }> {
  const state = args.state ?? app.state;
  await state.connect();
  const stored = parseState(await state.get(threadKey(args.conversationId)));
  return { automatedTurns: stored?.turnEndedAtMs.length ?? 0 };
}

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
  const key = threadKey(args.conversationId);
  return await withThreadLock(state, key, async () => {
    const earlier = parseState(await state.get(key))?.turnEndedAtMs ?? [];
    const turnEndedAtMs = [
      ...earlier.filter((endedAtMs) => nowMs - endedAtMs < windowMs),
      nowMs,
    ].slice(-maxTurns);
    const stored: AutomatedTurnLimitState = { turnEndedAtMs };
    await state.set(key, stored, JUNIOR_THREAD_STATE_TTL_MS);
    return {
      automatedTurns: turnEndedAtMs.length,
      reached: turnEndedAtMs.length >= maxTurns,
    };
  });
}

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
  const key = threadKey(args.conversationId);
  await withThreadLock(state, key, async () => {
    await state.delete(key);
  });
}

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
