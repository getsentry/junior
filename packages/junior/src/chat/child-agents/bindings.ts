import type { AppContext } from "@/app/context-types";
import { and, eq, isNotNull } from "drizzle-orm";
import { juniorAgentBindings, juniorConversations } from "@/db/schema";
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
export async function findChildAgentConversationId(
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
    .select({ conversationId: juniorConversations.conversationId })
    .from(juniorConversations)
    .where(
      and(
        eq(juniorConversations.parentConversationId, args.parentConversationId),
        eq(juniorConversations.conversationId, args.target),
        isNotNull(juniorConversations.agentConfig),
      ),
    )
    .limit(1);
  return rows[0]?.conversationId;
}
