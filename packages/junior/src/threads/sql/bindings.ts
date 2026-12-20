import { and, eq } from "drizzle-orm";
import { juniorThreadBindings } from "@/db/schema";
import type { JuniorSqlDatabase } from "@/db/db";

export interface ProviderThreadBinding {
  threadId: string;
  provider: string;
  providerDestinationId: string;
  providerTenantId: string;
  providerThreadId: string;
}

export type ProviderThreadReference = Omit<ProviderThreadBinding, "threadId">;

export async function getThreadIdByProviderThread(
  executor: JuniorSqlDatabase,
  args: ProviderThreadReference,
): Promise<string | undefined> {
  const rows = await executor
    .db()
    .select({ threadId: juniorThreadBindings.threadId })
    .from(juniorThreadBindings)
    .where(
      and(
        eq(juniorThreadBindings.provider, args.provider),
        eq(juniorThreadBindings.providerTenantId, args.providerTenantId),
        eq(
          juniorThreadBindings.providerDestinationId,
          args.providerDestinationId,
        ),
        eq(juniorThreadBindings.providerThreadId, args.providerThreadId),
      ),
    )
    .limit(1);
  return rows[0]?.threadId;
}

export async function claimProviderThreadOwner(
  executor: JuniorSqlDatabase,
  args: ProviderThreadBinding,
): Promise<string> {
  const rows = await executor
    .db()
    .insert(juniorThreadBindings)
    .values({
      threadId: args.threadId,
      provider: args.provider,
      providerDestinationId: args.providerDestinationId,
      providerTenantId: args.providerTenantId,
      providerThreadId: args.providerThreadId,
      createdAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ threadId: juniorThreadBindings.threadId });
  const ownerId =
    rows[0]?.threadId ?? (await getThreadIdByProviderThread(executor, args));
  if (!ownerId) {
    throw new Error("Provider conversation binding disappeared during claim");
  }
  return ownerId;
}

export async function claimProviderThread(
  executor: JuniorSqlDatabase,
  args: ProviderThreadBinding,
): Promise<boolean> {
  return (await claimProviderThreadOwner(executor, args)) === args.threadId;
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
  args: Omit<ProviderThreadReference, "providerThreadId">,
): Promise<string | undefined> {
  return await getThreadIdByProviderThread(executor, {
    ...args,
    providerThreadId: WHOLE_CHANNEL_THREAD_ID,
  });
}

export async function getWholeChannelOfThread(
  executor: JuniorSqlDatabase,
  args: { provider: string; threadId: string },
): Promise<
  | Pick<ProviderThreadBinding, "providerDestinationId" | "providerTenantId">
  | undefined
> {
  const rows = await executor
    .db()
    .select({
      providerDestinationId: juniorThreadBindings.providerDestinationId,
      providerTenantId: juniorThreadBindings.providerTenantId,
    })
    .from(juniorThreadBindings)
    .where(
      and(
        eq(juniorThreadBindings.threadId, args.threadId),
        eq(juniorThreadBindings.provider, args.provider),
        eq(juniorThreadBindings.providerThreadId, WHOLE_CHANNEL_THREAD_ID),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function unbindWholeChannel(
  executor: JuniorSqlDatabase,
  args: { provider: string; threadId: string },
): Promise<void> {
  await executor
    .db()
    .delete(juniorThreadBindings)
    .where(
      and(
        eq(juniorThreadBindings.threadId, args.threadId),
        eq(juniorThreadBindings.provider, args.provider),
        eq(juniorThreadBindings.providerThreadId, WHOLE_CHANNEL_THREAD_ID),
      ),
    );
}

export async function ownsWholeChannel(
  executor: JuniorSqlDatabase,
  args: Omit<ProviderThreadReference, "providerThreadId"> & {
    threadId: string;
  },
): Promise<boolean> {
  const { threadId, ...channel } = args;
  return (await getThreadIdByWholeChannel(executor, channel)) === threadId;
}
