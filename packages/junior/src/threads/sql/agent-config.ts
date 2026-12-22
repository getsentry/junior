import type { AppContext } from "@/app/context-types";
import { eq } from "drizzle-orm";
import { juniorThreads } from "@/db/schema";
import { agentConfigSchema, type AgentConfig } from "@/threads/agent-config";

export async function readAgentConfig(
  app: { sql: Pick<AppContext["sql"], "db"> },
  threadId: string,
): Promise<AgentConfig | undefined> {
  const [row] = await app.sql
    .db()
    .select({ agentConfig: juniorThreads.agentConfig })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return row?.agentConfig
    ? agentConfigSchema.parse(row.agentConfig)
    : undefined;
}
