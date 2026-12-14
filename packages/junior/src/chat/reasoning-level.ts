import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import * as z from "zod";

export const TURN_REASONING_LEVELS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

export type TurnReasoningLevel = (typeof TURN_REASONING_LEVELS)[number];

export function parseTurnReasoningLevel(value: unknown): TurnReasoningLevel {
  return z.enum(TURN_REASONING_LEVELS).parse(value);
}

export function toPiReasoningLevel(
  level: TurnReasoningLevel,
): ThinkingLevel | "off" {
  return level === "none" ? "off" : level;
}
