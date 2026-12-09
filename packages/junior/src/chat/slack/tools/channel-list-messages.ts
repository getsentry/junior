import type { AppContext } from "@/app/context-types";
import { SlackActionError } from "@/chat/slack/client";
import { listChannelMessages } from "@/chat/slack/channel";
import { parseSlackThreadId } from "@/chat/slack/context";
import type { SlackChannelId } from "@/chat/slack/ids";
import type { SlackMessageTs } from "@/chat/slack/timestamp";
import {
  parseSlackTimestampParam,
  slackTimestampParam,
} from "@/chat/slack/timestamp-param";
import {
  checkSlackChannelReadAccess,
  joinPublicChannelForRead,
} from "@/chat/slack/tool-support/channel-access";
import {
  resolveOptionalSlackChannelRef,
  slackChannelRefParam,
} from "@/chat/slack/tool-support/channel-target";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { SlackToolContext } from "@/chat/slack/tool-support/context";
import { slackMessageFields } from "@/chat/slack/tool-support/message-fields";

// Raw history messages averaged about 1k chars each, so 100 messages filled
// the tool result cap about half of the time. `next_cursor` pages further.
const DEFAULT_LIMIT = 25;

const booleanInput = (description: string) =>
  z
    .preprocess(
      (value) => (value === "true" ? true : value === "false" ? false : value),
      z.boolean(),
    )
    .describe(description);

/**
 * Accept numeric Slack ts bounds and recover matching
 * `slack:<channel>:<ts>` references before Slack API calls.
 */
function normalizeRangeTimestamp(
  field: "oldest" | "latest",
  value: number | string | undefined,
  targetChannelId: SlackChannelId,
):
  | { ok: true; value: SlackMessageTs | undefined }
  | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }

  const trimmed = String(value).trim();
  if (!trimmed) {
    return parseSlackTimestampParam(field, value);
  }

  const timestamp = parseSlackTimestampParam(field, trimmed);
  if (timestamp.ok && timestamp.value) {
    return timestamp;
  }

  // ast-grep-ignore: no-slack-thread-from-conversation-id -- read-only label or link; it does not post
  const slackThreadId = parseSlackThreadId(trimmed);
  const threadTimestamp = slackThreadId
    ? parseSlackTimestampParam(field, slackThreadId.threadTs)
    : undefined;
  if (slackThreadId && threadTimestamp?.ok && threadTimestamp.value) {
    if (slackThreadId.channelId === targetChannelId) {
      return threadTimestamp;
    }
  }

  return timestamp;
}

export const slackChannelListMessagesToolDefinition = zodToolDefinition({
  description: "List messages from Slack channel history.",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: true,
  },
  inputSchema: z.object({
    channel_id: slackChannelRefParam
      .nullable()
      .describe(
        "Omit to read the active channel. Another channel must be public.",
      )
      .optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .describe(
        `Maximum number of messages to return across pages. Defaults to ${DEFAULT_LIMIT}.`,
      )
      .nullable()
      .optional(),
    cursor: z
      .string()
      .min(1)
      .describe(
        "Cursor from `next_cursor` in a prior result. Use null or omit it for the first page; never invent a cursor.",
      )
      .nullable()
      .optional(),
    oldest: slackTimestampParam(
      "Oldest message timestamp (Slack ts) for range filtering.",
    )
      .nullable()
      .optional(),
    latest: slackTimestampParam(
      "Latest message timestamp (Slack ts) for range filtering.",
    )
      .nullable()
      .optional(),
    inclusive: booleanInput("Whether oldest/latest bounds should be inclusive.")
      .nullable()
      .optional(),
    max_pages: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .describe("Maximum number of API pages to traverse in a single call.")
      .nullable()
      .optional(),
  }),
  outputSchema: juniorToolOutputSchema,
});

/** Create the channel history tool with optional cross-channel targets. */
export function createSlackChannelListMessagesTool(
  app: Pick<AppContext, "config" | "stores">,
  context: SlackToolContext,
) {
  return zodTool({
    ...slackChannelListMessagesToolDefinition,
    execute: async ({
      channel_id,
      limit,
      cursor,
      oldest,
      latest,
      inclusive,
      max_pages,
    }) => {
      const target = await resolveOptionalSlackChannelRef(app, {
        field: "channel_id",
        value: channel_id ?? undefined,
        defaultChannelId: context.destinationChannelId,
        teamId: context.teamId,
      });
      const targetChannelId = target.channelId;

      const access = await checkSlackChannelReadAccess(app, {
        currentChannelIds: [
          context.destinationChannelId,
          context.locationChannelId,
        ],
        targetChannelId,
        teamId: context.teamId,
      });
      if (!access.allowed) {
        throw new ToolInputError(access.error);
      }

      const normalizedOldest = normalizeRangeTimestamp(
        "oldest",
        oldest ?? undefined,
        targetChannelId,
      );
      if (!normalizedOldest.ok) {
        throw new ToolInputError(normalizedOldest.error);
      }
      const normalizedLatest = normalizeRangeTimestamp(
        "latest",
        latest ?? undefined,
        targetChannelId,
      );
      if (!normalizedLatest.ok) {
        throw new ToolInputError(normalizedLatest.error);
      }

      const readHistory = async () =>
        listChannelMessages(app, {
          channelId: targetChannelId,
          limit: limit ?? DEFAULT_LIMIT,
          cursor: cursor ?? undefined,
          oldest: normalizedOldest.value,
          latest: normalizedLatest.value,
          inclusive: inclusive ?? undefined,
          maxPages: max_pages ?? undefined,
        });

      let result: Awaited<ReturnType<typeof listChannelMessages>> | undefined;
      let joined = false;
      let channelName = access.channelName ?? target.channelName;
      let readError: unknown;
      try {
        result = await readHistory();
      } catch (error) {
        readError = error;
        const canJoin =
          error instanceof SlackActionError &&
          error.code === "not_in_channel" &&
          access.isMember !== true;
        if (canJoin) {
          const joinResult = await joinPublicChannelForRead(app, {
            channelName,
            targetChannelId,
          });
          if (!joinResult.ok) {
            throw new ToolInputError(joinResult.error);
          }
          joined = true;
          channelName = joinResult.channelName ?? channelName;
          try {
            result = await readHistory();
            readError = undefined;
          } catch (retryError) {
            readError = retryError;
          }
        }
      }

      if (!result) {
        const error = readError;
        if (
          error instanceof SlackActionError &&
          error.apiError === "invalid_cursor"
        ) {
          throw new ToolInputError(
            "The supplied Slack history cursor is no longer valid. Retry the lookup without `cursor` to start from the newest page again.",
            { cause: error },
          );
        }
        if (error instanceof SlackActionError) {
          if (error.code === "not_in_channel") {
            throw new ToolInputError(
              "Could not read this Slack channel history because the bot is not in the channel. Ask someone to add the bot to the channel.",
              { cause: error },
            );
          }
          if (error.code === "missing_scope") {
            throw new ToolInputError(
              "Could not read this Slack channel history because this installation is missing history scopes. No change to the call can fix this.",
              { cause: error },
            );
          }
          throw new ToolInputError(
            "Could not read this Slack channel history. Check channel_id, or continue without it.",
            { cause: error },
          );
        }
        throw error;
      }

      return {
        channel_id: targetChannelId,
        ...(channelName ? { channel_name: channelName } : undefined),
        ...(joined ? { joined_channel: true } : undefined),
        count: result.messages.length,
        messages: result.messages.map((message) => ({
          ...slackMessageFields(message),
          ...(message.reply_count
            ? { reply_count: message.reply_count }
            : undefined),
        })),
        ...(result.nextCursor ? { next_cursor: result.nextCursor } : undefined),
      };
    },
  });
}
