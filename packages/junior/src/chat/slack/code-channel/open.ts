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
import { getThreadInfo, isPublicSlackChannel } from "@/chat/slack/channel";
import { SlackActionError } from "@/chat/slack/client";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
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
  await bindCodeChannelThread(app, {
    channelId: created.channelId,
    teamId: args.origin.teamId,
    threadId,
    title: args.title,
  });
  return { status: "opened", channelId: created.channelId, threadId };
}

async function bindCodeChannelThread(
  app: Pick<AppContext, "sql" | "stores">,
  args: {
    channelId: string;
    teamId: string;
    threadId: string;
    title: string;
  },
): Promise<string> {
  const destination = {
    platform: "slack" as const,
    teamId: args.teamId,
    channelId: args.channelId,
  };
  const threadStore = app.stores.threads;
  await threadStore.recordDestinationVisibility({
    destination,
    visibility: "public",
  });
  await threadStore.recordActivity({
    threadId: args.threadId,
    destination,
    kind: "thread",
    source: "internal",
    title: args.title,
    visibility: "public",
  });
  const bound = await claimProviderThread(app.sql, {
    threadId: args.threadId,
    provider: "slack",
    providerDestinationId: args.channelId,
    providerTenantId: args.teamId,
    providerThreadId: WHOLE_CHANNEL_THREAD_ID,
  });
  if (!bound) {
    throw new Error(
      `Code channel ${args.channelId} is bound to another Thread`,
    );
  }
  return args.threadId;
}

export async function adoptCodeChannel(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  args: { channelId: string | undefined; teamId: string | undefined },
): Promise<string | undefined> {
  const channelId = parseSlackChannelId(args.channelId);
  if (
    !channelId ||
    !args.teamId ||
    !isExperimentalFeatureEnabled(app, "code-channels")
  ) {
    return undefined;
  }
  const info = await getThreadInfo(app, channelId).catch((error: unknown) => {
    if (error instanceof SlackActionError) return undefined;
    throw error;
  });
  if (!info?.codeChannel || !isPublicSlackChannel(info)) return undefined;
  const digest = createHash("sha256")
    .update(`${args.teamId}\0${channelId}`)
    .digest("hex")
    .slice(0, 32);
  return await bindCodeChannelThread(app, {
    channelId,
    teamId: args.teamId,
    threadId: `code-channel:${digest}`,
    title: info.codeChannel.title ?? info.name ?? channelId,
  });
}
