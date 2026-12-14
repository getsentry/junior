import type { AppContext } from "@/app/context-types";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { agentTypeSchema } from "@/chat/child-agents/agent-types";
import { TURN_REASONING_LEVELS } from "@/chat/reasoning-level";
import { juniorThreads } from "@/db/schema";

export const agentConfigSchema = z
  .object({
    agentType: agentTypeSchema.optional(),
    fork: z.literal(true).optional(),
    reasoningLevel: z.enum(TURN_REASONING_LEVELS).optional(),
  })
  .strict();

export type AgentConfig = z.output<typeof agentConfigSchema>;

export async function readAgentConfig(
  app: { sql: Pick<AppContext["sql"], "db"> },
  conversationId: string,
): Promise<AgentConfig | undefined> {
  const [row] = await app.sql
    .db()
    .select({ agentConfig: juniorThreads.agentConfig })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId));
  return row?.agentConfig
    ? agentConfigSchema.parse(row.agentConfig)
    : undefined;
}
