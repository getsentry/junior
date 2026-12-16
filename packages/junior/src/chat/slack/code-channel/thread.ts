import type { AppContext } from "@/app/context-types";
import { getThreadIdByWholeChannel } from "@/threads/sql/bindings";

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
    conversationId: string;
    teamId: string | undefined;
  },
): Promise<boolean> {
  return (await readCodeChannelThreadId(app, args)) === args.conversationId;
}
