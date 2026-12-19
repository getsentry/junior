import { resolveGatewayModel } from "@/chat/pi/gateway-models";

const MIN_SAVINGS_RATIO = 0.2;
const MIN_EXPECTED_CALLS = 2;
const MAX_EXPECTED_CALLS = 12;

export interface ReplacementPrice {
  rawMicroUsd: number;
  replacementMicroUsd: number;
  savingsRatio: number;
}

function rates(modelId: string, inputTokens: number) {
  const { cost } = resolveGatewayModel(modelId);
  const tier = (cost.tiers ?? [])
    .filter((candidate) => inputTokens > candidate.inputTokensAbove)
    .sort((a, b) => a.inputTokensAbove - b.inputTokensAbove)
    .at(-1);
  return tier ?? cost;
}

export function expectedCalls(previousTurnModelCalls: number): number {
  return Math.min(
    MAX_EXPECTED_CALLS,
    Math.max(MIN_EXPECTED_CALLS, previousTurnModelCalls * 2),
  );
}

export function priceReplacement(args: {
  modelId: string;
  rawTokens: number;
  replacementTokens: number;
  expectedCalls: number;
  rawCacheWarm: boolean;
  workerMicroUsd: number;
}): ReplacementPrice | undefined {
  if (args.replacementTokens >= args.rawTokens || args.expectedCalls < 1) {
    return undefined;
  }
  const raw = rates(args.modelId, args.rawTokens);
  const replacement = rates(args.modelId, args.replacementTokens);
  const rawRead = raw.cacheRead || raw.input;
  const laterCalls = args.expectedCalls - 1;
  const rawMicroUsd =
    args.rawTokens *
    ((args.rawCacheWarm ? rawRead : raw.cacheWrite || raw.input) +
      laterCalls * rawRead);
  const replacementMicroUsd =
    args.workerMicroUsd +
    args.replacementTokens *
      ((replacement.cacheWrite || replacement.input) +
        laterCalls * (replacement.cacheRead || replacement.input));
  if (!Number.isFinite(rawMicroUsd) || rawMicroUsd <= 0) {
    return undefined;
  }
  return {
    rawMicroUsd,
    replacementMicroUsd,
    savingsRatio: (rawMicroUsd - replacementMicroUsd) / rawMicroUsd,
  };
}

export function replacementPays(price: ReplacementPrice | undefined): boolean {
  return price !== undefined && price.savingsRatio >= MIN_SAVINGS_RATIO;
}

export function workerMicroUsd(args: {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
}): number {
  const cost = rates(args.modelId, args.inputTokens);
  return args.inputTokens * cost.input + args.outputTokens * cost.output;
}
