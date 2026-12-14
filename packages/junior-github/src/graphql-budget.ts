import {
  EgressPolicyDenied,
  type EgressHookContext,
  type EgressResponseHookContext,
} from "@sentry/junior-plugin-api";

const GITHUB_SANDBOX_GRAPHQL_CONVERSATION_BUDGET = 2_000;

const GITHUB_GRAPHQL_HOST_RESERVE = 2_000;

const GITHUB_SANDBOX_GRAPHQL_IN_FLIGHT_LIMIT = 2;

const IN_FLIGHT_SLOT_MS = 60_000;

const HOUR_MS = 60 * 60 * 1000;
const RATE_LIMIT_CACHE_KEY = "graphql-rate-limit";

interface GitHubGraphqlRateLimit {
  remaining: number;
  resetAtMs: number;
  used: number;
}

function resetText(resetAtMs: number, nowMs: number): string {
  const time = new Date(resetAtMs).toISOString().slice(11, 16);
  const minutes = Math.max(1, Math.ceil((resetAtMs - nowMs) / 60_000));
  return `${time} UTC (in ${minutes} min)`;
}

function conversationKey(conversationId: string, hourStartMs: number): string {
  return `graphql-budget:${conversationId}:${hourStartMs}`;
}

function inFlightKey(conversationId: string): string {
  return `graphql-in-flight:${conversationId}`;
}

function heldSlots(starts: number[] | undefined, nowMs: number): number[] {
  return (starts ?? []).filter((start) => nowMs - start < IN_FLIGHT_SLOT_MS);
}

async function takeInFlightSlot(
  ctx: EgressHookContext,
  conversationId: string,
  nowMs: number,
): Promise<void> {
  let taken = false;
  await ctx.cache.update<number[]>(inFlightKey(conversationId), (current) => {
    const held = heldSlots(current, nowMs);
    if (held.length >= GITHUB_SANDBOX_GRAPHQL_IN_FLIGHT_LIMIT) {
      return { ttlMs: IN_FLIGHT_SLOT_MS, value: held };
    }
    taken = true;
    return { ttlMs: IN_FLIGHT_SLOT_MS, value: [...held, nowMs] };
  });
  if (taken) {
    return;
  }
  throw new EgressPolicyDenied(
    `GitHub GraphQL request denied: this Conversation already has ${GITHUB_SANDBOX_GRAPHQL_IN_FLIGHT_LIMIT} Sandbox GraphQL requests in flight. Wait for them to finish, and send GraphQL requests one after another, not in parallel.`,
  );
}

function spendsSandboxBudget(request: {
  operation?: string;
  withoutCredential?: true;
}): boolean {
  return !request.operation && !request.withoutCredential;
}

export async function assertGitHubSandboxGraphqlBudgetLeft(
  ctx: EgressHookContext,
): Promise<void> {
  if (!spendsSandboxBudget(ctx.request)) {
    return;
  }
  const nowMs = Date.now();
  const rateLimit =
    await ctx.cache.get<GitHubGraphqlRateLimit>(RATE_LIMIT_CACHE_KEY);
  if (
    rateLimit &&
    rateLimit.resetAtMs > nowMs &&
    rateLimit.remaining <= GITHUB_GRAPHQL_HOST_RESERVE
  ) {
    throw new EgressPolicyDenied(
      `GitHub GraphQL request denied: the App installation has ${rateLimit.remaining} GraphQL points left this hour, and Sandbox requests leave ${GITHUB_GRAPHQL_HOST_RESERVE} for host calls. It resets at ${resetText(rateLimit.resetAtMs, nowMs)}. Use REST endpoints such as \`gh api repos/{owner}/{repo}/pulls/{number}\` until then. Do not retry GraphQL before the reset.`,
    );
  }
  const { threadId: conversationId } = ctx.request;
  if (!conversationId) {
    return;
  }
  const hourStartMs = nowMs - (nowMs % HOUR_MS);
  const spent =
    (await ctx.cache.get<number>(
      conversationKey(conversationId, hourStartMs),
    )) ?? 0;
  if (spent < GITHUB_SANDBOX_GRAPHQL_CONVERSATION_BUDGET) {
    await takeInFlightSlot(ctx, conversationId, nowMs);
    return;
  }
  throw new EgressPolicyDenied(
    `GitHub GraphQL request denied: this Conversation has used ${spent} of its ${GITHUB_SANDBOX_GRAPHQL_CONVERSATION_BUDGET} Sandbox GraphQL points for this hour. The budget resets at ${resetText(hourStartMs + HOUR_MS, nowMs)}. Use REST endpoints such as \`gh api repos/{owner}/{repo}/pulls/{number}\` until then.`,
  );
}

export async function recordGitHubGraphqlSpend(
  ctx: EgressResponseHookContext,
): Promise<void> {
  const nowMs = Date.now();
  const { threadId: conversationId } = ctx.request;
  const sandboxConversationId =
    conversationId && spendsSandboxBudget(ctx.request)
      ? conversationId
      : undefined;
  if (sandboxConversationId && ctx.response.status !== 403) {
    await ctx.cache.update<number[]>(
      inFlightKey(sandboxConversationId),
      (current) => ({
        ttlMs: IN_FLIGHT_SLOT_MS,
        value: heldSlots(current, nowMs).slice(1),
      }),
    );
  }
  if (!ctx.grant.name.startsWith("installation-")) {
    return;
  }
  const { headers } = ctx.response;
  if (headers.get("x-ratelimit-resource") !== "graphql") {
    return;
  }
  const remaining = Number(headers.get("x-ratelimit-remaining"));
  const used = Number(headers.get("x-ratelimit-used"));
  const resetAtMs = Number(headers.get("x-ratelimit-reset")) * 1000;
  if (
    !Number.isInteger(remaining) ||
    !Number.isInteger(used) ||
    !(resetAtMs > nowMs)
  ) {
    return;
  }
  let cost = 0;
  await ctx.cache.update<GitHubGraphqlRateLimit>(
    RATE_LIMIT_CACHE_KEY,
    (current) => {
      const sameWindow = current?.resetAtMs === resetAtMs;
      if (sameWindow && used <= current.used) {
        return undefined;
      }
      cost = sameWindow ? used - current.used : 1;
      return {
        ttlMs: resetAtMs - nowMs,
        value: { remaining, resetAtMs, used },
      };
    },
  );
  if (!sandboxConversationId || cost === 0) {
    return;
  }
  const hourStartMs = nowMs - (nowMs % HOUR_MS);
  await ctx.cache.update<number>(
    conversationKey(sandboxConversationId, hourStartMs),
    (spent = 0) => ({
      ttlMs: hourStartMs + HOUR_MS - nowMs,
      value: spent + cost,
    }),
  );
}
