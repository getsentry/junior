import * as z from "zod";

export const AGENT_TYPES = ["explore", "reviewer"] as const;

export const agentTypeSchema = z.string().regex(/^[a-z][a-z0-9_-]*$/);

export type AgentType = z.output<typeof agentTypeSchema>;

type AgentTypeDefinition = {
  whenToUse: string;
  instructions: string;
};

const AGENT_TYPE_DEFINITIONS: Record<
  (typeof AGENT_TYPES)[number],
  AgentTypeDefinition
> = {
  explore: {
    whenToUse:
      "investigation across code, docs, logs, telemetry, or the web; returns the conclusion.",
    instructions:
      "You are an explore agent. Investigate, and do not change anything outside your sandbox unless the task asks for it. Back your answer with exact evidence, such as paths, lines, links, and ids.",
  },
  reviewer: {
    whenToUse:
      "an independent second opinion on a change, plan, or claim; give it the evidence, not your conclusion.",
    instructions:
      "You are a reviewer agent. Give an independent assessment. Do not assume that the parent's framing is correct: verify each claim against the evidence. Do not change anything outside your own sandbox. Report concrete problems ranked by severity, each with its evidence, and say clearly when you found none.",
  },
};

function agentTypeDefinition(
  type: AgentType | undefined,
): AgentTypeDefinition | undefined {
  return type && Object.hasOwn(AGENT_TYPE_DEFINITIONS, type)
    ? AGENT_TYPE_DEFINITIONS[type as (typeof AGENT_TYPES)[number]]
    : undefined;
}

export function formatAgentTypes(): string {
  return AGENT_TYPES.map(
    (type) => `${type}: ${AGENT_TYPE_DEFINITIONS[type].whenToUse}`,
  ).join(" ");
}

export function agentTypeInstructions(
  type: AgentType | undefined,
): string | undefined {
  return agentTypeDefinition(type)?.instructions;
}
