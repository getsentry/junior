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
import {
  parseSlackTeamId,
  type SlackChannelId,
  type SlackTeamId,
} from "@/chat/slack/ids";
import { resolveBotSlackTeamId } from "@/chat/identities/slack-workspace";
import type { SlackMessageTs } from "@/chat/slack/timestamp";
import type { SlackThreadReply } from "@/chat/slack/channel";
import {
  collectMessageFiles,
  slackMessageFields,
} from "@/chat/slack/tool-support/message-fields";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { JuniorSqlDatabase } from "@/db/db";
import { matchSlackAttachments } from "@/chat/slack/attachments";
import { resolveMentions } from "@/chat/identities/mentions";
import {
  labelSlackMentions,
  slackMentionedUserIds,
} from "@/chat/identities/slack-mention";
import { saveSlackUserNames } from "@/chat/slack/user";

interface SlackThreadReadAttachmentDeps {
  threadId: string;
  db: JuniorSqlDatabase;
}

async function findThreadIdsForSlackThread(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    channelId: SlackChannelId;
    teamId: SlackTeamId;
    threadTs: string;
  },
): Promise<string[]> {
  const store = app.stores.threads;
  const boundId = await store.getThreadIdByProviderThread({
    provider: "slack",
    providerDestinationId: args.channelId,
    providerTenantId: args.teamId,
    providerThreadId: args.threadTs,
  });
  const slackThreadId = `slack:${args.channelId}:${args.threadTs}`;
  const ids = boundId ? [boundId] : [];
  if (
    slackThreadId !== boundId &&
    (await store.get({ threadId: slackThreadId }))
  ) {
    ids.push(slackThreadId);
  }
  return ids;
}

export const slackThreadReadToolDefinition = zodToolDefinition({
  description:
    "Read a Slack thread, including message reaction users, from a shared archive URL or explicit channel + timestamp. Works for the current conversation and public channels. Returns `thread_ids` when you took part in the thread; pass one to `searchThreadEvents`.",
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

async function botTeamId(
  app: Pick<AppContext, "config" | "slackBotTeamIds">,
): Promise<SlackTeamId> {
  const teamId = parseSlackTeamId(await resolveBotSlackTeamId(app));
  if (!teamId) {
    throw new ToolInputError(
      "Could not read this Slack thread because this installation has no default Slack workspace. No change to the call can fix this.",
    );
  }
  return teamId;
}

export function createSlackThreadReadTool(
  app: Pick<
    AppContext,
    "config" | "slackBotTeamIds" | "slackUsers" | "sql" | "state" | "stores"
  >,
  context: SlackToolContext | undefined,
  attachmentDeps?: SlackThreadReadAttachmentDeps,
) {
  return zodTool({
    ...slackThreadReadToolDefinition,
    execute: async ({ url, channel_id, slack_ts, limit, max_pages }) => {
      const teamId = context?.teamId ?? (await botTeamId(app));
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
          teamId,
        });
        channelId = target.channelId;
        messageTs = parsedTs.value;
      } else {
        throw new ToolInputError(
          "Provide either a Slack message `url` or both `channel_id` and `slack_ts`.",
        );
      }

      const access = await checkSlackChannelReadAccess(app, {
        currentChannelIds: context
          ? [context.destinationChannelId, context.locationChannelId]
          : [],
        targetChannelId: channelId,
        teamId,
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
            threadId: attachmentDeps.threadId,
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
      const userIds = replies.flatMap((reply) => [
        ...(reply.user ? [reply.user] : []),
        ...slackMentionedUserIds(reply.text ?? ""),
      ]);
      await saveSlackUserNames(app, teamId, userIds);
      const [people = []] = await resolveMentions(app.sql, [
        { tenantId: teamId, texts: [], userIds },
      ]);
      const names = new Map(
        people.flatMap((person) => {
          const name = person.fullName ?? person.slackUserName;
          return person.slackUserId && name
            ? [[person.slackUserId, name] as const]
            : [];
        }),
      );
      const messages = replies.map((reply) => {
        const fields = slackMessageFields(reply, attachmentIdsBySlackFileId);
        const userName = reply.user ? names.get(reply.user) : undefined;
        return {
          ...fields,
          ...(userName ? { user_name: userName } : undefined),
          ...(fields.text
            ? { text: labelSlackMentions(fields.text, names) }
            : undefined),
        };
      });
      const threadIds = await findThreadIdsForSlackThread(app, {
        channelId,
        teamId,
        threadTs: resolvedThreadTs,
      });

      return {
        channel_id: channelId,
        ...(channelName ? { channel_name: channelName } : undefined),
        ...(joined ? { joined_channel: true } : undefined),
        target_message_ts: messageTs,
        thread_ts: resolvedThreadTs,
        ...(threadIds.length > 0 ? { thread_ids: threadIds } : undefined),
        count: messages.length,
        messages,
      };
    },
  });
}
