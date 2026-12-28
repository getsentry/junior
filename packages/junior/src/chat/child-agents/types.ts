import { actorSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { credentialContextSchema } from "@/chat/credentials/context";
import { TURN_REASONING_LEVELS } from "@/chat/reasoning-level";
import { agentTypeSchema } from "@/records/agent-type";
import { CHILD_AGENT_KINDS } from "@/threads/sql/child-agents";

const exactStringSchema = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());

export const agentNameSchema = exactStringSchema.max(64);

export const PARENT_AGENT_TARGET = "parent";

export const agentBindingSchema = z
  .object({
    childThreadId: exactStringSchema,
    name: agentNameSchema,
    parentThreadId: exactStringSchema,
  })
  .strict();

export const spawnChildAgentInputSchema = z
  .object({
    actor: actorSchema,
    actorIdentityId: exactStringSchema.optional(),
    requesterIdentityId: exactStringSchema.optional(),
    agentName: agentNameSchema.optional(),
    credentialContext: credentialContextSchema.optional(),
    idempotencyKey: exactStringSchema,
    input: exactStringSchema,
    kind: z.enum(CHILD_AGENT_KINDS).default("task"),
    parentThreadId: exactStringSchema,
    parentToolCallId: exactStringSchema,
    agentType: agentTypeSchema.optional(),
    fork: z.literal(true).optional(),
    reasoningLevel: z.enum(TURN_REASONING_LEVELS).optional(),
    title: exactStringSchema.optional(),
  })
  .strict();

export type AgentBinding = z.output<typeof agentBindingSchema>;
export type SpawnChildAgentInput = z.input<typeof spawnChildAgentInputSchema>;
