import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { getSlackClient, withSlackRetries } from "@/chat/slack/client";
import { SlackActionError } from "@/chat/slack-format/action-error";
import {
  parseSlackChannelId,
  type SlackChannelId,
} from "@/chat/slack-format/ids";
import type { SlackMessageTs } from "@/chat/slack-format/timestamp";

const createResponseSchema = z.object({
  channel_id: z.string().min(1),
});

const REFUSED_ERRORS = new Set([
  "channel_not_viewable",
  "feature_disabled",
  "invalid_origin_link",
  "missing_scope",
  "origin_channel_externally_shared",
  "origin_channel_is_file_channel",
  "ratelimited",
  "restricted_action",
  "user_not_enabled",
]);

const CHANNEL_EXISTS_ERRORS = new Set(["invite_failed", "open_failed"]);

type CreateCodeChannelResult =
  | { status: "created"; channelId: SlackChannelId }
  | { status: "refused"; error: string };

type CreateCodeChannelArgs = {
  name: string;
  originChannelId: SlackChannelId;
  originMessageTs: SlackMessageTs;
  sessionId: string;
};

async function callCreate(
  app: Pick<AppContext, "config">,
  args: CreateCodeChannelArgs,
): Promise<SlackChannelId> {
  const response = await withSlackRetries(
    () =>
      getSlackClient(app).apiCall("agents.conversations.create", {
        name: args.name,
        origin_channel_id: args.originChannelId,
        origin_message_ts: args.originMessageTs,
        session_id: args.sessionId,
      }),
    1,
    { action: "agents.conversations.create", idempotent: true },
  );
  const channelId = parseSlackChannelId(
    createResponseSchema.parse(response).channel_id,
  );
  if (!channelId) {
    throw new Error("agents.conversations.create returned no channel id");
  }
  return channelId;
}

function slackErrorCode(error: unknown): string | undefined {
  if (!(error instanceof SlackActionError)) return undefined;
  return error.code === "rate_limited" ? "ratelimited" : error.apiError;
}

export async function createCodeChannel(
  app: Pick<AppContext, "config">,
  args: CreateCodeChannelArgs,
): Promise<CreateCodeChannelResult> {
  try {
    return { status: "created", channelId: await callCreate(app, args) };
  } catch (error) {
    const code = slackErrorCode(error);
    if (code && REFUSED_ERRORS.has(code)) {
      return { status: "refused", error: code };
    }
    if (!code || !CHANNEL_EXISTS_ERRORS.has(code)) {
      throw error;
    }
  }
  return { status: "created", channelId: await callCreate(app, args) };
}

export type CodeChannelStatus = "active" | "processing" | "suspended";

export type ContextBarItem = {
  icon: "folder";
  key: string;
  label: string;
  url?: string;
};

export type PullRequestStatus = "closed" | "merged" | "open";

async function callAgentsMethod(
  app: Pick<AppContext, "config">,
  method: string,
  params: Record<string, unknown>,
): Promise<void> {
  await withSlackRetries(() => getSlackClient(app).apiCall(method, params), 3, {
    action: method,
    idempotent: true,
  });
}

export async function setCodeChannelStatus(
  app: Pick<AppContext, "config">,
  channelId: string,
  status: CodeChannelStatus,
): Promise<void> {
  await callAgentsMethod(app, "agents.sessions.setStatus", {
    channel_id: channelId,
    status,
  });
}

export async function setCodeChannelProperties(
  app: Pick<AppContext, "config">,
  channelId: string,
  codeChannel: {
    context_bar_items: ContextBarItem[];
    pr_status: PullRequestStatus;
  },
): Promise<void> {
  await callAgentsMethod(app, "agents.conversations.setProperties", {
    channel_id: channelId,
    code_channel: codeChannel,
  });
}

export async function setCodeChannelPullRequestView(
  app: Pick<AppContext, "config">,
  channelId: string,
  view: { prUrl: string; viewKey: string },
): Promise<void> {
  await callAgentsMethod(app, "agents.conversations.setView", {
    channel_id: channelId,
    type: "pull_request",
    view_key: view.viewKey,
    pr_url: view.prUrl,
  });
}

export async function archiveCodeChannel(
  app: Pick<AppContext, "config">,
  channelId: string,
  summaryMessageTs: string | undefined,
): Promise<void> {
  try {
    await callAgentsMethod(app, "agents.conversations.archive", {
      channel_id: channelId,
      ...(summaryMessageTs
        ? { summary_message_ts: summaryMessageTs }
        : undefined),
    });
  } catch (error) {
    if (slackErrorCode(error) !== "already_archived") throw error;
  }
}
