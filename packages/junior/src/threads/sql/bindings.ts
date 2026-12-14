import { and, eq } from "drizzle-orm";
import { juniorThreadBindings } from "@/db/schema";
import type { JuniorSqlDatabase } from "@/db/db";

export interface ProviderThreadBinding {
  conversationId: string;
  provider: string;
  providerDestinationId: string;
  providerTenantId: string;
  providerConversationId: string;
}

export type ProviderThreadReference = Omit<
  ProviderThreadBinding,
  "conversationId"
>;

/** Resolve the durable conversation bound to provider-owned coordinates. */
export async function getThreadIdByProviderThread(
  executor: JuniorSqlDatabase,
  args: ProviderThreadReference,
): Promise<string | undefined> {
  const rows = await executor
    .db()
    .select({ conversationId: juniorThreadBindings.conversationId })
    .from(juniorThreadBindings)
    .where(
      and(
        eq(juniorThreadBindings.provider, args.provider),
        eq(juniorThreadBindings.providerTenantId, args.providerTenantId),
        eq(
          juniorThreadBindings.providerDestinationId,
          args.providerDestinationId,
        ),
        eq(
          juniorThreadBindings.providerConversationId,
          args.providerConversationId,
        ),
      ),
    )
    .limit(1);
  return rows[0]?.conversationId;
}

/**
 * Bind provider coordinates to a durable conversation unless another
 * conversation has them. Return the conversation that has them.
 */
export async function claimProviderThreadOwner(
  executor: JuniorSqlDatabase,
  args: ProviderThreadBinding,
): Promise<string> {
  const rows = await executor
    .db()
    .insert(juniorThreadBindings)
    .values({ ...args, createdAt: new Date() })
    .onConflictDoNothing()
    .returning({ conversationId: juniorThreadBindings.conversationId });
  const ownerId =
    rows[0]?.conversationId ??
    (await getThreadIdByProviderThread(executor, args));
  if (!ownerId) {
    throw new Error("Provider conversation binding disappeared during claim");
  }
  return ownerId;
}

/**
 * Bind provider coordinates to a durable conversation unless another
 * conversation has them. Return whether they belong to this conversation.
 */
export async function claimProviderThread(
  executor: JuniorSqlDatabase,
  args: ProviderThreadBinding,
): Promise<boolean> {
  return (
    (await claimProviderThreadOwner(executor, args)) === args.conversationId
  );
}

/** Bind provider coordinates to a durable conversation in the caller's SQL scope. */
export async function bindProviderThread(
  executor: JuniorSqlDatabase,
  args: ProviderThreadBinding,
): Promise<void> {
  if (!(await claimProviderThread(executor, args))) {
    throw new Error(
      "Provider conversation is already bound to another conversation",
    );
  }
}
