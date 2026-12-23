import * as z from "zod";
import { agentTypeSchema } from "@/chat/child-agents/agent-types";
import { TURN_REASONING_LEVELS } from "@/chat/reasoning-level";

export const agentConfigSchema = z
  .object({
    agentType: agentTypeSchema.optional(),
    fork: z.literal(true).optional(),
    reasoningLevel: z.enum(TURN_REASONING_LEVELS).optional(),
  })
  .strict();

export type AgentConfig = z.output<typeof agentConfigSchema>;
