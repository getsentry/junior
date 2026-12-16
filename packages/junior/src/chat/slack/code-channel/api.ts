import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  getSlackClient,
  SlackActionError,
  withSlackRetries,
} from "@/chat/slack/client";
import { parseSlackChannelId, type SlackChannelId } from "@/chat/slack/ids";
import type { SlackMessageTs } from "@/chat/slack/timestamp";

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
