import { createHash } from "node:crypto";
import type { AppContext } from "@/app/context-types";
import { logInfo } from "@/chat/logging";
import type { Source } from "@sentry/junior-plugin-api";
import {
  parseSlackChannelId,
  parseSlackTeamId,
  type SlackChannelId,
  type SlackTeamId,
} from "@/chat/slack/ids";
import {
  parseSlackMessageTs,
  type SlackMessageTs,
} from "@/chat/slack/timestamp";
import {
  claimProviderThread,
  WHOLE_CHANNEL_THREAD_ID,
} from "@/threads/sql/bindings";
import { createCodeChannel } from "./api";

export type CodeChannelOrigin = {
  channelId: SlackChannelId;
  messageTs: SlackMessageTs;
  teamId: SlackTeamId;
};

export function readCodeChannelOrigin(
  source: Source,
): CodeChannelOrigin | undefined {
  const slack = source.kind === "slack" ? source : undefined;
  const channelId = parseSlackChannelId(slack?.channelId);
  const teamId = parseSlackTeamId(slack?.teamId);
  const messageTs = parseSlackMessageTs(slack?.messageTs);
  return channelId && teamId && messageTs
    ? { channelId, messageTs, teamId }
    : undefined;
}

type OpenCodeChannelResult =
  | { status: "opened"; channelId: string; threadId: string }
  | { status: "refused"; error: string };

function codeChannelThreadId(
  originThreadId: string,
  idempotencyKey: string,
): string {
  const digest = createHash("sha256")
    .update(`${originThreadId}\0${idempotencyKey}`)
    .digest("hex")
    .slice(0, 32);
  return `code-channel:${digest}`;
}

export async function openCodeChannelThread(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  args: {
    idempotencyKey: string;
    origin: CodeChannelOrigin;
    originThreadId: string;
    title: string;
  },
): Promise<OpenCodeChannelResult> {
  const threadId = codeChannelThreadId(
    args.originThreadId,
    args.idempotencyKey,
  );
  const created = await createCodeChannel(app, {
    name: args.title,
    originChannelId: args.origin.channelId,
    originMessageTs: args.origin.messageTs,
    sessionId: threadId,
  });
  if (created.status === "refused") {
    logInfo("slack.code_channel.refused", {
      "app.slack.api_error_code": created.error,
    });
    return created;
  }
  const destination = {
    platform: "slack" as const,
    teamId: args.origin.teamId,
    channelId: created.channelId,
  };
  const threadStore = app.stores.conversations;
  await threadStore.recordDestinationVisibility({
    destination,
    visibility: "public",
  });
  await threadStore.recordActivity({
    conversationId: threadId,
    destination,
    kind: "thread",
    source: "internal",
    title: args.title,
    visibility: "public",
  });
  const bound = await claimProviderThread(app.sql, {
    conversationId: threadId,
    provider: "slack",
    providerDestinationId: created.channelId,
    providerTenantId: args.origin.teamId,
    providerConversationId: WHOLE_CHANNEL_THREAD_ID,
  });
  if (!bound) {
    throw new Error(
      `Code channel ${created.channelId} is bound to another Thread`,
    );
  }
  return { status: "opened", channelId: created.channelId, threadId };
}
