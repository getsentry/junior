import type { AppContext } from "@/app/context-types";
import { and, eq, isNotNull } from "drizzle-orm";
import { juniorAgentBindings, juniorThreads } from "@/db/schema";
import { agentBindingSchema, type AgentBinding } from "./types";

function bindingFromRow(
  row: typeof juniorAgentBindings.$inferSelect,
): AgentBinding {
  return agentBindingSchema.parse({
    childThreadId: row.childThreadId,
    name: row.name,
    parentThreadId: row.parentThreadId,
  });
}

export async function getAgentBinding(
  app: Pick<AppContext, "sql">,
  args: {
    name: string;
    parentThreadId: string;
  },
): Promise<AgentBinding | undefined> {
  const rows = await app.sql
    .db()
    .select()
    .from(juniorAgentBindings)
    .where(
      and(
        eq(juniorAgentBindings.parentThreadId, args.parentThreadId),
        eq(juniorAgentBindings.name, args.name),
      ),
    );
  return rows[0] ? bindingFromRow(rows[0]) : undefined;
}

export async function findChildAgentThreadId(
  app: Pick<AppContext, "sql">,
  args: {
    parentThreadId: string;
    target: string;
  },
): Promise<string | undefined> {
  const binding = await getAgentBinding(app, {
    name: args.target,
    parentThreadId: args.parentThreadId,
  });
  if (binding) {
    return binding.childThreadId;
  }
  const rows = await app.sql
    .db()
    .select({ threadId: juniorThreads.threadId })
    .from(juniorThreads)
    .where(
      and(
        eq(juniorThreads.parentThreadId, args.parentThreadId),
        eq(juniorThreads.threadId, args.target),
        isNotNull(juniorThreads.agentConfig),
      ),
    )
    .limit(1);
  return rows[0]?.threadId;
}
