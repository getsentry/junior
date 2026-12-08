import type { AppContext } from "@/app/context-types";
import { SlackActionError } from "@/chat/slack/client";
import { listSlackThreadReplies } from "@/chat/slack/channel";
import {
  checkSlackChannelReadAccess,
  joinPublicChannelForRead,
} from "@/chat/slack/tool-support/channel-access";
import {
  resolveSlackChannelRef,
  slackChannelRefParam,
} from "@/chat/slack/tool-support/channel-target";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { parseSlackMessageReference } from "@/chat/slack/tool-support/slack-message-url";
import type { SlackToolContext } from "@/chat/slack/tool-support/context";
import {
  parseRequiredSlackTimestampParam,
  slackTimestampParam,
} from "@/chat/slack/timestamp-param";
import type { SlackChannelId, SlackTeamId } from "@/chat/slack/ids";
import type { SlackMessageTs } from "@/chat/slack/timestamp";
import type { SlackFileRef, SlackThreadReply } from "@/chat/slack/channel";
import {
  extractAttachmentFiles,
  renderAttachmentText,
} from "@/chat/slack/message/attachments";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { JuniorSqlDatabase } from "@/db/db";
import { matchSlackAttachments } from "@/chat/slack/attachments";

interface SlackThreadReadAttachmentDeps {
  conversationId: string;
  db: JuniorSqlDatabase;
}

/**
 * Combine top-level `files` with files nested inside `attachments`
 * (forwarded/shared messages carry their files there), deduped by id.
 */
function collectMessageFiles(msg: SlackThreadReply): SlackFileRef[] {
  const seen = new Set<string>();
  const files: SlackFileRef[] = [];
  for (const file of [
    ...(msg.files ?? []),
    ...extractAttachmentFiles(msg.attachments),
  ]) {
    if (!file.id || seen.has(file.id)) continue;
    seen.add(file.id);
    files.push(file);
  }
  return files;
}

/** Project a thread reply to safe output fields (strips url_private etc). */
function sanitizeMessage(
  msg: SlackThreadReply,
  attachmentIdsBySlackFileId: ReadonlyMap<string, string>,
) {
  const attachmentText = renderAttachmentText(msg.attachments);
  const files = collectMessageFiles(msg);

  return {
    slack_ts: msg.ts,
    user: msg.user,
    text: msg.text,
    thread_ts: msg.thread_ts,
    subtype: msg.subtype,
    bot_id: msg.bot_id,
    type: msg.type,
    ...(msg.reactions?.length
      ? {
          reactions: msg.reactions.map((reaction) => ({
            name: reaction.name,
            count: reaction.count,
            users: reaction.users,
          })),
        }
      : undefined),
    ...(attachmentText ? { attachment_text: attachmentText } : undefined),
    ...(files.length
      ? {
          files: files.map((f) => ({
            id: f.id,
            name: f.name,
            mimetype: f.mimetype,
            size: f.size,
            ...(f.id && attachmentIdsBySlackFileId.get(f.id)
              ? { attachment_id: attachmentIdsBySlackFileId.get(f.id) }
              : undefined),
          })),
        }
      : undefined),
  };
}

/**
 * Find stored Conversations for a Slack thread.
 *
 * A thread that an automation run started is bound to the run's Conversation.
 * Other threads use `slack:<channel>:<threadTs>`. Return both when both exist.
 */
async function findSlackThreadConversationIds(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    channelId: SlackChannelId;
    teamId: SlackTeamId;
    threadTs: string;
  },
): Promise<string[]> {
  const store = app.stores.conversations;
  const boundId = await store.getConversationIdByProviderConversation({
    provider: "slack",
    providerDestinationId: args.channelId,
    providerTenantId: args.teamId,
    providerConversationId: args.threadTs,
  });
  const slackThreadId = `slack:${args.channelId}:${args.threadTs}`;
  const ids = boundId ? [boundId] : [];
  if (
    slackThreadId !== boundId &&
    (await store.get({ conversationId: slackThreadId }))
  ) {
    ids.push(slackThreadId);
  }
  return ids;
}

export const slackThreadReadToolDefinition = zodToolDefinition({
  description:
    "Read a Slack thread, including message reaction users, from a shared archive URL or explicit channel + timestamp. Works for the current conversation and public channels. Returns `conversation_ids` when you took part in the thread; pass one to `searchConversationEvents`.",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: true,
  },
  inputSchema: z.object({
    url: z
      .string()
      .min(1)
      .describe("Slack message archive URL.")
      .nullable()
      .optional(),
    channel_id: slackChannelRefParam.nullable().optional(),
    slack_ts: slackTimestampParam(
      "Slack message timestamp. May be the thread root or any message in the thread.",
    )
      .nullable()
      .optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .describe("Maximum number of thread messages to fetch.")
      .nullable()
      .optional(),
    max_pages: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .describe("Maximum number of Slack API pages to traverse.")
      .nullable()
      .optional(),
  }),
  outputSchema: juniorToolOutputSchema,
});

/** Create a tool that reads a Slack thread from a shared message URL or explicit coordinates. */
export function createSlackThreadReadTool(
  app: Pick<AppContext, "config" | "stores">,
  context: SlackToolContext,
  attachmentDeps?: SlackThreadReadAttachmentDeps,
) {
  return zodTool({
    ...slackThreadReadToolDefinition,
    execute: async ({ url, channel_id, slack_ts, limit, max_pages }) => {
      let channelId: SlackChannelId;
      let messageTs: SlackMessageTs;
      let threadTs: SlackMessageTs | undefined;

      if (url) {
        const parsed = parseSlackMessageReference(url);
        if (!parsed.ok) {
          throw new ToolInputError(
            `${parsed.error}. Set url to a Slack message link, such as https://example.slack.com/archives/C123/p1712345678123456, or set channel_id and slack_ts.`,
          );
        }
        channelId = parsed.reference.channelId;
        messageTs = parsed.reference.messageTs;
        threadTs = parsed.reference.threadTs;
      } else if (channel_id && slack_ts) {
        const parsedTs = parseRequiredSlackTimestampParam("slack_ts", slack_ts);
        if (!parsedTs.ok) {
          throw new ToolInputError(parsedTs.error);
        }
        const target = await resolveSlackChannelRef(app, {
          field: "channel_id",
          value: channel_id,
          teamId: context.teamId,
        });
        channelId = target.channelId;
        messageTs = parsedTs.value;
      } else {
        throw new ToolInputError(
          "Provide either a Slack message `url` or both `channel_id` and `slack_ts`.",
        );
      }

      const access = await checkSlackChannelReadAccess(app, {
        currentChannelIds: [
          context.destinationChannelId,
          context.locationChannelId,
        ],
        targetChannelId: channelId,
        teamId: context.teamId,
      });
      if (!access.allowed) {
        throw new ToolInputError(access.error);
      }

      const lookupTs = threadTs ?? messageTs;
      const readReplies = async () =>
        listSlackThreadReplies(app, {
          channelId,
          threadTs: lookupTs,
          limit: limit ?? 1000,
          maxPages: max_pages ?? undefined,
        });

      let replies: SlackThreadReply[] | undefined;
      let joined = false;
      let channelName = access.channelName;
      let readError: unknown;
      try {
        replies = await readReplies();
      } catch (error) {
        readError = error;
        const canJoin =
          error instanceof SlackActionError &&
          error.code === "not_in_channel" &&
          access.isMember !== true;
        if (canJoin) {
          const joinResult = await joinPublicChannelForRead(app, {
            channelName,
            targetChannelId: channelId,
          });
          if (!joinResult.ok) {
            throw new ToolInputError(joinResult.error);
          }
          joined = true;
          channelName = joinResult.channelName ?? channelName;
          try {
            replies = await readReplies();
            readError = undefined;
          } catch (retryError) {
            readError = retryError;
          }
        }
      }

      if (!replies) {
        const error = readError;
        if (error instanceof SlackActionError) {
          if (error.code === "not_in_channel") {
            throw new ToolInputError(
              "Could not read this Slack thread because the bot is not in the channel. Ask someone to add the bot to the channel.",
              { cause: error },
            );
          }
          if (error.code === "missing_scope") {
            throw new ToolInputError(
              "Could not read this Slack thread because this installation is missing history scopes. No change to the call can fix this.",
              { cause: error },
            );
          }
          throw new ToolInputError(
            "Could not read this Slack thread. Check url, or channel_id and slack_ts, or continue without it.",
            {
              cause: error,
            },
          );
        }
        throw error;
      }

      if (replies.length === 0) {
        throw new ToolInputError(
          "No messages found for this thread. Check url, or channel_id and slack_ts.",
        );
      }

      const root = replies[0];
      const resolvedThreadTs =
        threadTs ?? root?.thread_ts ?? root?.ts ?? lookupTs;

      const slackFileIds = replies.flatMap((reply) =>
        collectMessageFiles(reply)
          .map((file) => file.id)
          .filter((fileId): fileId is string => Boolean(fileId)),
      );
      const storedAttachments = attachmentDeps
        ? await matchSlackAttachments({
            conversationId: attachmentDeps.conversationId,
            db: attachmentDeps.db,
            providerIds: slackFileIds,
          })
        : [];
      const attachmentIdsBySlackFileId = new Map(
        storedAttachments.flatMap((attachment) =>
          attachment.providerId
            ? [[attachment.providerId, attachment.id] as const]
            : [],
        ),
      );
      const messages = replies.map((reply) =>
        sanitizeMessage(reply, attachmentIdsBySlackFileId),
      );
      const conversationIds = await findSlackThreadConversationIds(app, {
        channelId,
        teamId: context.teamId,
        threadTs: resolvedThreadTs,
      });

      return {
        channel_id: channelId,
        ...(channelName ? { channel_name: channelName } : undefined),
        ...(joined ? { joined_channel: true } : undefined),
        target_message_ts: messageTs,
        thread_ts: resolvedThreadTs,
        ...(conversationIds.length > 0
          ? { conversation_ids: conversationIds }
          : undefined),
        count: messages.length,
        messages,
      };
    },
  });
}
