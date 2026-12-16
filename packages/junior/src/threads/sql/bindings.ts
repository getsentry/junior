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

export async function getThreadIdByProviderThread(
  executor: JuniorSqlDatabase,
  args: ProviderThreadReference,
): Promise<string | undefined> {
  const rows = await executor
    .db()
    .select({ conversationId: juniorThreadBindings.threadId })
    .from(juniorThreadBindings)
    .where(
      and(
        eq(juniorThreadBindings.provider, args.provider),
        eq(juniorThreadBindings.providerTenantId, args.providerTenantId),
        eq(
          juniorThreadBindings.providerDestinationId,
          args.providerDestinationId,
        ),
        eq(juniorThreadBindings.providerThreadId, args.providerConversationId),
      ),
    )
    .limit(1);
  return rows[0]?.conversationId;
}

export async function claimProviderThreadOwner(
  executor: JuniorSqlDatabase,
  args: ProviderThreadBinding,
): Promise<string> {
  const rows = await executor
    .db()
    .insert(juniorThreadBindings)
    .values({
      threadId: args.conversationId,
      provider: args.provider,
      providerDestinationId: args.providerDestinationId,
      providerTenantId: args.providerTenantId,
      providerThreadId: args.providerConversationId,
      createdAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ conversationId: juniorThreadBindings.threadId });
  const ownerId =
    rows[0]?.conversationId ??
    (await getThreadIdByProviderThread(executor, args));
  if (!ownerId) {
    throw new Error("Provider conversation binding disappeared during claim");
  }
  return ownerId;
}

export async function claimProviderThread(
  executor: JuniorSqlDatabase,
  args: ProviderThreadBinding,
): Promise<boolean> {
  return (
    (await claimProviderThreadOwner(executor, args)) === args.conversationId
  );
}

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

export const WHOLE_CHANNEL_THREAD_ID = "*";

export async function getThreadIdByWholeChannel(
  executor: JuniorSqlDatabase,
  args: Omit<ProviderThreadReference, "providerConversationId">,
): Promise<string | undefined> {
  return await getThreadIdByProviderThread(executor, {
    ...args,
    providerConversationId: WHOLE_CHANNEL_THREAD_ID,
  });
}
