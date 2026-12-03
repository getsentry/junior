import * as z from "zod";
import type { SlackActionToken } from "@/chat/slack/action-token";
import {
  getSlackClient,
  SlackActionError,
  withSlackRetries,
} from "@/chat/slack/client";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { AppContext } from "@/app/context-types";

const DEFAULT_LIMIT = 10;
const DEFAULT_CONTENT_TYPES = ["messages"] as const;
const CONTENT_TYPES = ["messages", "files", "channels", "users"] as const;

/** Unix-second bound for public search filters. */
const unixTimestampParam = z.coerce.number().int().nonnegative();

/**
 * Optional search bound at the use site. Blank strings omit the filter instead
 * of coercing to epoch. Shared value shape stays required above.
 */
function optionalUnixTimestampParam(description: string) {
  return z
    .preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? undefined : value,
      unixTimestampParam.optional(),
    )
    .describe(description);
}

/** Normalize an optional bound after input parse (or raw test execute paths). */
function normalizeOptionalUnixTimestamp(value: unknown): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return unixTimestampParam.parse(value);
}

/** Canonical public-search message result. */
const searchMessageSchema = z.object({
  author_name: z.string().min(1).optional().describe("Author display name."),
  author_user_id: z.string().min(1).optional().describe("Author user ID."),
  channel_id: z.string().min(1).describe("Channel ID."),
  channel_name: z.string().min(1).optional().describe("Channel name."),
  message_ts: z.string().min(1).describe("Message timestamp."),
  content: z.string().describe("Message text."),
  is_author_bot: z
    .boolean()
    .optional()
    .describe("Whether the author is a bot."),
  url: z.string().url().describe("Link to the message."),
});

/** Canonical public-search file result. */
const searchFileSchema = z.object({
  file_id: z.string().min(1).describe("File ID."),
  title: z.string().min(1).optional().describe("File title."),
  name: z.string().min(1).optional().describe("File name."),
  filetype: z.string().min(1).optional().describe("File type."),
  user_id: z.string().min(1).optional().describe("Uploader user ID."),
  user_name: z.string().min(1).optional().describe("Uploader user name."),
  channel_id: z.string().min(1).optional().describe("Channel ID."),
  channel_name: z.string().min(1).optional().describe("Channel name."),
  url: z.string().url().optional().describe("Link to the file."),
  content: z
    .string()
    .min(1)
    .optional()
    .describe("File preview or content snippet."),
});

/** Canonical public-search channel result. */
const searchChannelSchema = z.object({
  channel_id: z.string().min(1).describe("Channel ID."),
  channel_name: z.string().min(1).optional().describe("Channel name."),
  is_private: z
    .boolean()
    .optional()
    .describe("Whether the channel is private."),
  is_member: z.boolean().optional().describe("Whether the bot is a member."),
  topic: z.string().min(1).optional().describe("Channel topic."),
  purpose: z.string().min(1).optional().describe("Channel purpose."),
  url: z.string().url().optional().describe("Link to the channel."),
});

/** Canonical public-search user result. */
const searchUserSchema = z.object({
  user_id: z.string().min(1).describe("User ID."),
  user_name: z.string().min(1).optional().describe("Username."),
  real_name: z.string().min(1).optional().describe("Real name."),
  display_name: z.string().min(1).optional().describe("Display name."),
  title: z.string().min(1).optional().describe("Profile title."),
  url: z.string().url().optional().describe("Link to the profile."),
});

const publicSearchOutputSchema = juniorToolOutputSchema.extend({
  query: z.string().describe("Search query."),
  content_types: z
    .array(z.enum(CONTENT_TYPES))
    .describe("Content types included in the search."),
  count: z.number().int().nonnegative().describe("Total matched results."),
  messages: z.array(searchMessageSchema).describe("Matched messages."),
  files: z.array(searchFileSchema).describe("Matched files."),
  channels: z.array(searchChannelSchema).describe("Matched channels."),
  users: z.array(searchUserSchema).describe("Matched users."),
  next_cursor: z
    .string()
    .min(1)
    .optional()
    .describe("Cursor for the next result page."),
});

type SearchMessage = z.infer<typeof searchMessageSchema>;
type SearchFile = z.infer<typeof searchFileSchema>;
type SearchChannel = z.infer<typeof searchChannelSchema>;
type SearchUser = z.infer<typeof searchUserSchema>;

const nonEmptyString = z.string().trim().min(1);

/** Keep valid non-empty strings; drop blank, whitespace, and non-string values. */
const optionalWireString = z.preprocess((value) => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}, nonEmptyString.optional());

/** Keep valid absolute URLs; drop blank, invalid, and non-string values. */
const optionalWireUrl = z.preprocess((value) => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    new URL(trimmed);
    return trimmed;
  } catch {
    return undefined;
  }
}, z.string().url().optional());

/** Keep booleans; drop every other type. */
const optionalWireBoolean = z.preprocess(
  (value) => (typeof value === "boolean" ? value : undefined),
  z.boolean().optional(),
);

/** Slack wire shape for one search message. */
const slackSearchMessageWireSchema = z
  .object({
    author_name: optionalWireString,
    author_user_id: optionalWireString,
    channel_id: nonEmptyString,
    channel_name: optionalWireString,
    message_ts: nonEmptyString,
    content: z.string(),
    is_author_bot: optionalWireBoolean,
    permalink: z.string().url(),
  })
  .transform((value): SearchMessage => ({
    channel_id: value.channel_id,
    message_ts: value.message_ts,
    content: value.content,
    url: value.permalink,
    ...(value.author_name ? { author_name: value.author_name } : undefined),
    ...(value.author_user_id
      ? { author_user_id: value.author_user_id }
      : undefined),
    ...(value.channel_name ? { channel_name: value.channel_name } : undefined),
    ...(value.is_author_bot !== undefined
      ? { is_author_bot: value.is_author_bot }
      : undefined),
  }));

/** Slack wire shape for one search file. */
const slackSearchFileWireSchema = z
  .object({
    id: optionalWireString,
    file_id: optionalWireString,
    title: optionalWireString,
    name: optionalWireString,
    filetype: optionalWireString,
    file_type: optionalWireString,
    user: optionalWireString,
    user_id: optionalWireString,
    username: optionalWireString,
    user_name: optionalWireString,
    channel_id: optionalWireString,
    channel_name: optionalWireString,
    permalink: optionalWireUrl,
    content: optionalWireString,
    preview: optionalWireString,
  })
  .transform((value): SearchFile | undefined => {
    const fileId = value.file_id ?? value.id;
    if (!fileId) {
      return undefined;
    }
    return {
      file_id: fileId,
      ...(value.title ? { title: value.title } : undefined),
      ...(value.name ? { name: value.name } : undefined),
      ...((value.filetype ?? value.file_type)
        ? { filetype: value.filetype ?? value.file_type }
        : undefined),
      ...((value.user_id ?? value.user)
        ? { user_id: value.user_id ?? value.user }
        : undefined),
      ...((value.user_name ?? value.username)
        ? { user_name: value.user_name ?? value.username }
        : undefined),
      ...(value.channel_id ? { channel_id: value.channel_id } : undefined),
      ...(value.channel_name
        ? { channel_name: value.channel_name }
        : undefined),
      ...(value.permalink ? { url: value.permalink } : undefined),
      ...((value.content ?? value.preview)
        ? { content: value.content ?? value.preview }
        : undefined),
    };
  });

/** Read the channel ID from a Slack archive permalink such as `/archives/C123`. */
function channelIdFromPermalink(permalink: string | undefined) {
  return permalink?.match(/\/archives\/([A-Z0-9]+)(?:[/?#]|$)/)?.[1];
}

/** Slack wire shape for one search channel. */
const slackSearchChannelWireSchema = z
  .object({
    id: optionalWireString,
    channel_id: optionalWireString,
    name: optionalWireString,
    channel_name: optionalWireString,
    is_private: optionalWireBoolean,
    is_member: optionalWireBoolean,
    topic: optionalWireString,
    purpose: optionalWireString,
    permalink: optionalWireUrl,
  })
  .transform((value): SearchChannel | undefined => {
    // Slack's channel hits carry the ID only in the permalink.
    const channelId =
      value.channel_id ?? value.id ?? channelIdFromPermalink(value.permalink);
    if (!channelId) {
      return undefined;
    }
    return {
      channel_id: channelId,
      ...((value.channel_name ?? value.name)
        ? { channel_name: value.channel_name ?? value.name }
        : undefined),
      ...(value.is_private !== undefined
        ? { is_private: value.is_private }
        : undefined),
      ...(value.is_member !== undefined
        ? { is_member: value.is_member }
        : undefined),
      ...(value.topic ? { topic: value.topic } : undefined),
      ...(value.purpose ? { purpose: value.purpose } : undefined),
      ...(value.permalink ? { url: value.permalink } : undefined),
    };
  });

/** Slack wire shape for one search user. */
const slackSearchUserWireSchema = z
  .object({
    id: optionalWireString,
    user_id: optionalWireString,
    name: optionalWireString,
    username: optionalWireString,
    user_name: optionalWireString,
    real_name: optionalWireString,
    display_name: optionalWireString,
    title: optionalWireString,
    permalink: optionalWireUrl,
  })
  .transform((value): SearchUser | undefined => {
    const userId = value.user_id ?? value.id;
    if (!userId) {
      return undefined;
    }
    return {
      user_id: userId,
      ...((value.user_name ?? value.name ?? value.username)
        ? { user_name: value.user_name ?? value.name ?? value.username }
        : undefined),
      ...(value.real_name ? { real_name: value.real_name } : undefined),
      ...(value.display_name
        ? { display_name: value.display_name }
        : undefined),
      ...(value.title ? { title: value.title } : undefined),
      ...(value.permalink ? { url: value.permalink } : undefined),
    };
  });

const slackSearchResponseSchema = z.object({
  results: z
    .object({
      messages: z.array(z.unknown()).default([]),
      files: z.array(z.unknown()).default([]),
      channels: z.array(z.unknown()).default([]),
      users: z.array(z.unknown()).default([]),
      // Slack often returns "" on the final page; omit rather than fail the parse.
      next_cursor: optionalWireString,
    })
    .default({
      messages: [],
      files: [],
      channels: [],
      users: [],
    }),
});

function parseItems<T>(
  values: unknown[],
  schema: z.ZodType<T | undefined>,
): T[] {
  const items: T[] = [];
  for (const value of values) {
    const parsed = schema.safeParse(value);
    if (parsed.success && parsed.data !== undefined) {
      items.push(parsed.data);
    }
  }
  return items;
}

function explicitSearchError(error: SlackActionError): string | undefined {
  if (error.code === "missing_scope") {
    const needed = error.needed?.trim();
    if (needed) {
      return `Public Slack search is unavailable because this installation is missing the \`${needed}\` scope. Use slackChannelListMessages or slackThreadRead when you know the channel.`;
    }
    return "Public Slack search is unavailable because this installation is missing a required search scope (`search:read.public`, and `search:read.files` / `search:read.users` when those content types are requested). Use slackChannelListMessages or slackThreadRead when you know the channel.";
  }
  if (error.code === "feature_unavailable") {
    return "Public Slack search is not available for this Slack workspace or app installation. Use slackChannelListMessages or slackThreadRead when you know the channel.";
  }
  if (error.apiError === "invalid_action_token") {
    return "Public Slack search could not use the current Slack interaction token. Ask again in a new message or mention.";
  }
  return undefined;
}

function normalizeContentTypes(
  contentTypes: Array<(typeof CONTENT_TYPES)[number]> | null | undefined,
): Array<(typeof CONTENT_TYPES)[number]> {
  const selected = contentTypes?.length
    ? contentTypes
    : [...DEFAULT_CONTENT_TYPES];
  return [...new Set(selected)];
}

export const slackPublicSearchToolDefinition = zodToolDefinition({
  description:
    "Search live public Slack content across the workspace. Defaults to messages; optionally include files, channels, or users. Private channels and DMs are never searched.",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: true,
  },
  inputSchema: z.object({
    query: z.string().trim().min(1).max(500).describe("Slack search query."),
    content_types: z
      .array(z.enum(CONTENT_TYPES))
      .min(1)
      .max(4)
      .nullable()
      .describe("Content types to include. Omit or use null for messages.")
      .optional(),
    after: optionalUnixTimestampParam("Unix timestamp lower bound.").nullable(),
    before: optionalUnixTimestampParam(
      "Unix timestamp upper bound.",
    ).nullable(),
    cursor: z
      .string()
      .min(1)
      .nullable()
      .describe(
        "Cursor for the next result page. Omit or use null for the first page.",
      )
      .optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .nullable()
      .describe("Maximum results to return; Slack allows at most 20.")
      .optional(),
    sort: z
      .enum(["score", "timestamp"])
      .nullable()
      .describe("Rank by relevance or timestamp.")
      .optional(),
    sort_dir: z
      .enum(["asc", "desc"])
      .nullable()
      .describe("Sort direction.")
      .optional(),
  }),
  outputSchema: publicSearchOutputSchema,
});

/** Create the public-channel Slack search tool. */
export function createSlackPublicSearchTool(
  app: Pick<AppContext, "config">,
  actionToken?: SlackActionToken,
) {
  return zodTool({
    ...slackPublicSearchToolDefinition,
    execute: async ({
      query,
      content_types,
      after,
      before,
      cursor,
      limit,
      sort,
      sort_dir,
    }) => {
      if (!actionToken) {
        throw new ToolInputError(
          "Public Slack search needs a fresh interactive mention or DM. Slack only issues the short-lived action token on those turns, so resumes and scheduled runs cannot search the workspace. Ask again in a new message, or use channel history / thread read when you already know the channel.",
        );
      }
      try {
        const normalizedContentTypes = normalizeContentTypes(content_types);
        const normalizedAfter = normalizeOptionalUnixTimestamp(after);
        const normalizedBefore = normalizeOptionalUnixTimestamp(before);
        const response = slackSearchResponseSchema.parse(
          await withSlackRetries(
            () =>
              getSlackClient(app).apiCall("assistant.search.context", {
                action_token: actionToken,
                query,
                channel_types: ["public_channel"],
                content_types: normalizedContentTypes,
                include_bots: true,
                limit: limit ?? DEFAULT_LIMIT,
                ...(normalizedAfter !== undefined
                  ? { after: normalizedAfter }
                  : undefined),
                ...(normalizedBefore !== undefined
                  ? { before: normalizedBefore }
                  : undefined),
                ...(cursor ? { cursor } : undefined),
                ...(sort ? { sort } : undefined),
                ...(sort_dir ? { sort_dir } : undefined),
              }),
            3,
            {
              action: "assistant.search.context",
              idempotent: true,
            },
          ),
        );
        const messages = parseItems(
          response.results.messages,
          slackSearchMessageWireSchema,
        );
        const files = parseItems(
          response.results.files,
          slackSearchFileWireSchema,
        );
        const channels = parseItems(
          response.results.channels,
          slackSearchChannelWireSchema,
        );
        const users = parseItems(
          response.results.users,
          slackSearchUserWireSchema,
        );
        const count =
          messages.length + files.length + channels.length + users.length;

        return {
          query,
          content_types: normalizedContentTypes,
          count,
          messages,
          files,
          channels,
          users,
          ...(response.results.next_cursor
            ? { next_cursor: response.results.next_cursor }
            : undefined),
        };
      } catch (error) {
        if (error instanceof SlackActionError) {
          const message = explicitSearchError(error);
          if (message) {
            throw new ToolInputError(message, { cause: error });
          }
        }
        throw error;
      }
    },
  });
}
