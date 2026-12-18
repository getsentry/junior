import type { AppContext } from "@/app/context-types";
import {
  getThreadIdByWholeChannel,
  getWholeChannelOfThread,
  unbindWholeChannel,
} from "@/threads/sql/bindings";

export async function readCodeChannelThreadId(
  app: Pick<AppContext, "sql">,
  args: { channelId: string | undefined; teamId: string | undefined },
): Promise<string | undefined> {
  if (!args.channelId || !args.teamId) return undefined;
  return await getThreadIdByWholeChannel(app.sql, {
    provider: "slack",
    providerDestinationId: args.channelId,
    providerTenantId: args.teamId,
  });
}

export async function ownsCodeChannel(
  app: Pick<AppContext, "sql">,
  args: {
    channelId: string | undefined;
    threadId: string;
    teamId: string | undefined;
  },
): Promise<boolean> {
  return (await readCodeChannelThreadId(app, args)) === args.threadId;
}

export async function readThreadCodeChannel(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<{ channelId: string; teamId: string } | undefined> {
  const binding = await getWholeChannelOfThread(app.sql, {
    provider: "slack",
    threadId,
  });
  return binding
    ? {
        channelId: binding.providerDestinationId,
        teamId: binding.providerTenantId,
      }
    : undefined;
}

export async function closeThreadCodeChannel(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<void> {
  await unbindWholeChannel(app.sql, { provider: "slack", threadId });
}
