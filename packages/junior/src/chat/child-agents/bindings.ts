import type { AppContext } from "@/app/context-types";
import { and, eq, isNotNull } from "drizzle-orm";
import { juniorAgentBindings, juniorThreads } from "@/db/schema";
import { agentBindingSchema, type AgentBinding } from "./types";

function bindingFromRow(
  row: typeof juniorAgentBindings.$inferSelect,
): AgentBinding {
  return agentBindingSchema.parse({
    childConversationId: row.childConversationId,
    name: row.name,
    parentConversationId: row.parentConversationId,
  });
}

/** Read one named child binding in its parent-agent scope. */
export async function getAgentBinding(
  app: Pick<AppContext, "sql">,
  args: {
    name: string;
    parentConversationId: string;
  },
): Promise<AgentBinding | undefined> {
  const rows = await app.sql
    .db()
    .select()
    .from(juniorAgentBindings)
    .where(
      and(
        eq(juniorAgentBindings.parentConversationId, args.parentConversationId),
        eq(juniorAgentBindings.name, args.name),
      ),
    );
  return rows[0] ? bindingFromRow(rows[0]) : undefined;
}

/**
 * Find a direct child agent of one parent by name or child Conversation id.
 * Each child agent stores its agent config.
 */
export async function findChildAgentThreadId(
  app: Pick<AppContext, "sql">,
  args: {
    parentConversationId: string;
    target: string;
  },
): Promise<string | undefined> {
  const binding = await getAgentBinding(app, {
    name: args.target,
    parentConversationId: args.parentConversationId,
  });
  if (binding) {
    return binding.childConversationId;
  }
  const rows = await app.sql
    .db()
    .select({ conversationId: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        eq(juniorThreads.parentConversationId, args.parentConversationId),
        eq(juniorThreads.conversationId, args.target),
        isNotNull(juniorThreads.agentConfig),
      ),
    )
    .limit(1);
  return rows[0]?.conversationId;
}
