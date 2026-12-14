import { isProviderRetryError } from "@/chat/services/provider-error";

export const MINUTE_MS = 60_000;

const GAP_BIN_EDGES_MS: readonly number[] = [
  10_000,
  20_000,
  30_000,
  45_000,
  MINUTE_MS,
  1.5 * MINUTE_MS,
  2 * MINUTE_MS,
  3 * MINUTE_MS,
  4 * MINUTE_MS,
  5 * MINUTE_MS,
  7 * MINUTE_MS,
  10 * MINUTE_MS,
  15 * MINUTE_MS,
  20 * MINUTE_MS,
  30 * MINUTE_MS,
  45 * MINUTE_MS,
  60 * MINUTE_MS,
  90 * MINUTE_MS,
  120 * MINUTE_MS,
  240 * MINUTE_MS,
  Infinity,
];
const GAP_BIN_COUNT = GAP_BIN_EDGES_MS.length;

const BLEND_PSEUDOCOUNT = 20;

const THREAD_BLEND_PSEUDOCOUNT = 100;

const MIN_GAP_SAMPLES = 20;

export const MIN_WARMUP_PREFIX_TOKENS = 50_000;

const WARMUP_COST_PER_READ = 1.1;

export function warmupPrice(cacheReadPrice: number): number {
  return cacheReadPrice * WARMUP_COST_PER_READ;
}

export const IDLE_HORIZON_MS = 55 * MINUTE_MS;

export const CHILD_WAIT_IDLE_HORIZON_MS = 2 * IDLE_HORIZON_MS;

export function idleHorizonMs(waitingOn: WaitingOn | undefined): number {
  return waitingOn === "child" ? CHILD_WAIT_IDLE_HORIZON_MS : IDLE_HORIZON_MS;
}

export function warmupFailureCountsAsMiss(error: unknown): boolean {
  return !isProviderRetryError(error);
}

export const TIMER_START_DELAY_MS = 2 * MINUTE_MS;

export function timerFloorMaxDueIdleMs(prices: {
  cacheReadPrice: number;
  cacheWritePrice: number;
  cacheTtlMs: number;
}): number {
  const savedPerReturn = prices.cacheWritePrice - prices.cacheReadPrice;
  if (prices.cacheReadPrice <= 0 || savedPerReturn <= 0) return 0;
  const maxWarmups =
    Math.ceil(savedPerReturn / warmupPrice(prices.cacheReadPrice)) - 1;
  return (
    prices.cacheTtlMs +
    maxWarmups * (prices.cacheTtlMs - WARMUP_MARGIN_MS) -
    TIMER_START_DELAY_MS
  );
}

export const NO_REPLY_GAP_MS = 24 * 60 * MINUTE_MS;

interface GapHistogram {
  counts: number[];
  total: number;
}

function binIndex(gapMs: number): number {
  return GAP_BIN_EDGES_MS.findIndex((edge) => gapMs < edge);
}

function histogramOf(gapsMs: readonly number[]): GapHistogram {
  const counts = Array.from({ length: GAP_BIN_COUNT }, () => 0);
  for (const gap of gapsMs) {
    counts[binIndex(gap)]! += 1;
  }
  return { counts, total: gapsMs.length };
}

function blendHistograms(
  own: GapHistogram,
  prior: GapHistogram,
  pseudocount: number,
): GapHistogram {
  if (own.total === 0 || prior.total === 0) {
    return own.total === 0 ? prior : own;
  }
  const weight = Math.min(own.total / pseudocount, 1);
  return {
    counts: own.counts.map(
      (count, index) =>
        (weight * count) / own.total +
        ((1 - weight) * prior.counts[index]!) / prior.total,
    ),
    total: 1,
  };
}

function survival(histogram: GapHistogram, tMs: number): number {
  if (histogram.total === 0) return 1;
  const index = binIndex(tMs);
  let surviving = 0;
  for (let i = index + 1; i < GAP_BIN_COUNT; i++) {
    surviving += histogram.counts[i]!;
  }
  const binStart = index > 0 ? GAP_BIN_EDGES_MS[index - 1]! : 0;
  const fractionPast = Math.min(
    1,
    Math.max(0, (tMs - binStart) / (GAP_BIN_EDGES_MS[index]! - binStart)),
  );
  surviving += histogram.counts[index]! * (1 - fractionPast);
  return surviving / histogram.total;
}

function returnProbability(
  histogram: GapHistogram,
  idleMs: number,
  windowMs: number,
): number {
  const now = survival(histogram, idleMs);
  if (now < 0.001) return 0;
  return Math.max(0, (now - survival(histogram, idleMs + windowMs)) / now);
}

export const WARMUP_MARGIN_MS = 20_000;

export type WorkState = "open" | "done" | "none";

export interface GapSegmentInput {
  userActor: boolean;
  endedTurns: number;
  workState: WorkState;
  archived: boolean;
}

export function gapSegment(input: GapSegmentInput): string {
  if (input.archived) return `archived:${input.workState}`;
  const depth =
    input.endedTurns === 0 ? "1" : input.endedTurns < 3 ? "2-3" : "4+";
  return `${input.userActor ? "user" : "system"}:${depth}:${input.workState}`;
}

export function parentGapSegment(input: GapSegmentInput): string | undefined {
  if (!input.archived && input.workState === "none") return undefined;
  return gapSegment({ ...input, workState: "none", archived: false });
}

export type WaitingOn = "child" | "review" | "watch";

const WAITING_SEGMENT_SUFFIXES: Record<WaitingOn, string> = {
  child: "child",
  review: "review",
  watch: "automation",
};

export function waitingGapSegment(segment: string, waitingOn: WaitingOn) {
  return `${segment}:${WAITING_SEGMENT_SUFFIXES[waitingOn]}`;
}

export function segmentNeedsParent(segmentGaps: number): boolean {
  return segmentGaps < BLEND_PSEUDOCOUNT;
}

export interface WarmupDecisionInput {
  conversationGapsMs: readonly number[];
  globalGapsMs: readonly number[];
  priorGapsMs?: readonly (readonly number[])[];
  idleMs: number;
  idleHorizonMs: number;
  cacheExpiryIdleMs: number;
  cacheTtlMs: number;
  prefixTokens: number;
  cacheReadPrice: number;
  cacheWritePrice: number;
  timerDueIdleMs?: number;
}

function returnCurve(
  input: Pick<
    WarmupDecisionInput,
    "conversationGapsMs" | "globalGapsMs" | "priorGapsMs"
  >,
) {
  const conversation = histogramOf(input.conversationGapsMs);
  const segments = [histogramOf(input.globalGapsMs)];
  for (const gapsMs of input.priorGapsMs ?? []) {
    if (!segmentNeedsParent(segments.at(-1)!.total)) break;
    segments.push(histogramOf(gapsMs));
  }
  const segmentGaps = segments.reduce((sum, list) => sum + list.total, 0);
  const histogram = blendHistograms(
    conversation,
    segments.reduceRight((prior, own) =>
      blendHistograms(own, prior, BLEND_PSEUDOCOUNT),
    ),
    THREAD_BLEND_PSEUDOCOUNT,
  );
  return {
    histogram,
    conversationGaps: conversation.total,
    segmentGaps,
    parentPrior: segmentGaps > segments[0]!.total,
  };
}

export interface WarmupDecision {
  warm: boolean;
  reason:
    | "warm"
    | "timer"
    | "prefix_too_small"
    | "no_savings"
    | "horizon"
    | "few_gaps"
    | "unlikely_return";
  returnProbability: number;
  returnsPerWarmup: number;
  threshold: number;
  parentPrior: boolean;
}

export function decideWarmup(input: WarmupDecisionInput): WarmupDecision {
  const savedPerReturn = input.cacheWritePrice - input.cacheReadPrice;
  const threshold =
    savedPerReturn > 0
      ? Math.min(warmupPrice(input.cacheReadPrice) / savedPerReturn, 1)
      : 1;
  const { histogram, conversationGaps, segmentGaps, parentPrior } =
    returnCurve(input);
  const probability = returnProbability(
    histogram,
    input.idleMs,
    Math.min(input.cacheTtlMs, input.idleHorizonMs - input.idleMs),
  );
  const perWarmup = returnsPerWarmup(
    histogram,
    input.idleMs,
    input.idleHorizonMs,
    input.cacheExpiryIdleMs,
    input.cacheTtlMs,
  );
  const decision = (reason: WarmupDecision["reason"]): WarmupDecision => ({
    warm: reason === "warm" || reason === "timer",
    reason,
    returnProbability: probability,
    returnsPerWarmup: perWarmup,
    threshold,
    parentPrior,
  });
  if (input.prefixTokens < MIN_WARMUP_PREFIX_TOKENS) {
    return decision("prefix_too_small");
  }
  if (threshold >= 1) {
    return decision("no_savings");
  }
  const timerFloor = timerFloorApplies(input);
  const reason =
    input.idleMs >= input.idleHorizonMs
      ? "horizon"
      : conversationGaps + segmentGaps < MIN_GAP_SAMPLES
        ? "few_gaps"
        : perWarmup >= threshold
          ? "warm"
          : "unlikely_return";
  return decision(reason !== "warm" && timerFloor ? "timer" : reason);
}

function timerFloorApplies(
  input: Pick<WarmupDecisionInput, "cacheExpiryIdleMs" | "timerDueIdleMs">,
): boolean {
  return (
    input.timerDueIdleMs !== undefined &&
    input.cacheExpiryIdleMs < input.timerDueIdleMs + TIMER_START_DELAY_MS
  );
}

function returnsPerWarmup(
  histogram: GapHistogram,
  idleMs: number,
  horizonMs: number,
  cacheExpiryIdleMs: number,
  ttlMs: number,
): number {
  const now = survival(histogram, idleMs);
  const intervalMs = ttlMs - WARMUP_MARGIN_MS;
  if (now < 0.001 || intervalMs <= 0) return 0;
  const leftAtExpiry = survival(
    histogram,
    Math.min(cacheExpiryIdleMs, horizonMs),
  );
  let best = 0;
  let warmups = 0;
  for (let startMs = idleMs; startMs < horizonMs; startMs += intervalMs) {
    warmups += survival(histogram, startMs) / now;
    const endMs = Math.min(startMs + ttlMs, horizonMs);
    const returns =
      Math.max(0, leftAtExpiry - survival(histogram, endMs)) / now;
    best = Math.max(best, returns / warmups);
  }
  return best;
}

export interface IdleCompactionChoiceInput extends WarmupDecisionInput {
  compactedTokens: number;
  canWarm: boolean;
  prefixChanged: boolean;
}

export type IdleCompactionChoice = "compact" | "warm" | "stop";

export interface IdleCompactionChoiceResult {
  choice: IdleCompactionChoice;
  costs: Record<IdleCompactionChoice, number>;
}

export function chooseIdleCompaction(
  input: IdleCompactionChoiceInput,
): IdleCompactionChoiceResult {
  const { histogram, conversationGaps, segmentGaps } = returnCurve(input);
  const S = (ms: number) =>
    survival(histogram, Math.min(ms, input.idleHorizonMs));
  const now = S(input.idleMs);
  const readFull = input.cacheReadPrice * input.prefixTokens;
  const warmupFull = warmupPrice(input.cacheReadPrice) * input.prefixTokens;
  const writeFull = input.cacheWritePrice * input.prefixTokens;
  const writeCompacted = input.cacheWritePrice * input.compactedTokens;
  const intervalMs = input.cacheTtlMs - WARMUP_MARGIN_MS;
  const end = S(input.idleHorizonMs);
  const options = (
    startMs: number,
    expiryMs: number,
    canWarm: boolean,
  ): Record<IdleCompactionChoice, number> => {
    const left = S(startMs);
    const nextMs = startMs + intervalMs;
    const warm =
      !canWarm || intervalMs <= 0
        ? Infinity
        : left * warmupFull +
          (left - S(nextMs)) * readFull +
          (nextMs < input.idleHorizonMs
            ? best(options(nextMs, startMs + input.cacheTtlMs, true))
            : 0);
    return {
      compact: (left - end) * writeCompacted,
      stop:
        (left - S(expiryMs)) * (input.prefixChanged ? writeFull : readFull) +
        (S(expiryMs) - end) * writeFull,
      warm,
    };
  };
  const costs = options(input.idleMs, input.cacheExpiryIdleMs, input.canWarm);
  const perIdle = (cost: number) => (now > 0 ? cost / now : cost);
  return {
    choice:
      input.canWarm && timerFloorApplies(input)
        ? "warm"
        : conversationGaps + segmentGaps < MIN_GAP_SAMPLES
          ? "compact"
          : cheapest(costs),
    costs: {
      compact: perIdle(costs.compact),
      stop: perIdle(costs.stop),
      warm: perIdle(costs.warm),
    },
  };
}

const CHOICE_ORDER: readonly IdleCompactionChoice[] = [
  "compact",
  "stop",
  "warm",
];

function cheapest(
  costs: Record<IdleCompactionChoice, number>,
): IdleCompactionChoice {
  return CHOICE_ORDER.reduce((best, choice) =>
    costs[choice] < costs[best] ? choice : best,
  );
}

function best(costs: Record<IdleCompactionChoice, number>): number {
  return costs[cheapest(costs)];
}
