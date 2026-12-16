import { actorSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { credentialContextSchema } from "@/chat/credentials/context";
import { TURN_REASONING_LEVELS } from "@/chat/reasoning-level";
import { agentTypeSchema } from "./agent-types";
import type { StoredThreadStatus } from "@/threads/sql/stored-status";
import { CHILD_AGENT_RESULTS } from "./results";

const exactStringSchema = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());

export const agentNameSchema = exactStringSchema.max(64);

export const CHILD_AGENT_KINDS = ["thread", "task"] as const;
export type ChildAgentKind = (typeof CHILD_AGENT_KINDS)[number];

export const PARENT_AGENT_TARGET = "parent";

export const agentBindingSchema = z
  .object({
    childConversationId: exactStringSchema,
    name: agentNameSchema,
    parentConversationId: exactStringSchema,
  })
  .strict();

export const spawnChildAgentInputSchema = z
  .object({
    actor: actorSchema,
    actorIdentityId: exactStringSchema.optional(),
    agentName: agentNameSchema.optional(),
    credentialContext: credentialContextSchema.optional(),
    idempotencyKey: exactStringSchema,
    input: exactStringSchema,
    kind: z.enum(CHILD_AGENT_KINDS).default("task"),
    parentConversationId: exactStringSchema,
    parentToolCallId: exactStringSchema,
    agentType: agentTypeSchema.optional(),
    fork: z.literal(true).optional(),
    reasoningLevel: z.enum(TURN_REASONING_LEVELS).optional(),
    title: exactStringSchema.optional(),
  })
  .strict();

export type AgentBinding = z.output<typeof agentBindingSchema>;
export type ChildAgentSender = {
  agentName?: string;
  childConversationId: string;
  parentConversationId: string;
  parentIsRoot?: true;
  parentIsLead?: true;
  title?: string;
};
export type SpawnChildAgentInput = z.input<typeof spawnChildAgentInputSchema>;

export type ChildAgent = {
  agentName?: string;
  archivedAtMs?: number;
  childConversationId: string;
  kind: ChildAgentKind;
  lastResult?: (typeof CHILD_AGENT_RESULTS)[number];
  running: boolean;
  status: StoredThreadStatus;
  title?: string;
  updatedAtMs: number;
  workingSinceMs?: number;
};
