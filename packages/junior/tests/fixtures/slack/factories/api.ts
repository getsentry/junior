import {
  TEST_BOT_USER_ID,
  TEST_CANVAS_ID,
  TEST_CHANNEL_ID,
  TEST_FILE_ID,
  TEST_LIST_ID,
  TEST_MESSAGE_TS,
  TEST_THREAD_TS,
  TEST_USER_ID,
  slackTimestamp,
} from "./ids";

type SlackErrorInput = {
  error: string;
  needed?: string;
  provided?: string;
} & Record<string, unknown>;

export function slackOk<T extends Record<string, unknown>>(
  payload?: T,
): { ok: true } & T {
  return {
    ok: true,
    ...(payload ?? ({} as T)),
  };
}

export function slackError(
  input: SlackErrorInput,
): { ok: false } & SlackErrorInput {
  return {
    ok: false,
    ...input,
  };
}

export function authTestOk(
  input: {
    botId?: string;
    teamId?: string;
    userId?: string;
    userName?: string;
  } = {},
): {
  ok: true;
  bot_id: string;
  team_id: string;
  user: string;
  user_id: string;
} {
  return slackOk({
    bot_id: input.botId ?? "B_TEST_BOT",
    team_id: input.teamId ?? "T123",
    user: input.userName ?? "junior",
    // Not the default person: Junior skips its own user's messages.
    user_id: input.userId ?? TEST_BOT_USER_ID,
  });
}

export function teamInfoOk(
  input: {
    domain?: string;
    id?: string;
    name?: string;
  } = {},
): {
  ok: true;
  team: {
    domain: string;
    id: string;
    name: string;
  };
} {
  return slackOk({
    team: {
      domain: input.domain ?? "example",
      id: input.id ?? "T123",
      name: input.name ?? "Example",
    },
  });
}

export function chatPostMessageOk(
  input: { ts?: string; channel?: string } = {},
): { ok: true; ts: string; channel: string } {
  return slackOk({
    ts: input.ts ?? TEST_MESSAGE_TS,
    channel: input.channel ?? TEST_CHANNEL_ID,
  });
}

export function chatPostEphemeralOk(input: { messageTs?: string } = {}): {
  ok: true;
  message_ts: string;
} {
  return slackOk({
    message_ts: input.messageTs ?? TEST_MESSAGE_TS,
  });
}

export function chatGetPermalinkOk(input: { permalink?: string } = {}): {
  ok: true;
  permalink: string;
} {
  return slackOk({
    permalink:
      input.permalink ??
      `https://example.invalid/${TEST_CHANNEL_ID}/${TEST_MESSAGE_TS}`,
  });
}

/** Builds the successful Slack response used when opening a DM conversation. */
export function conversationsOpenOk(input: { channelId?: string } = {}): {
  ok: true;
  channel: { id: string };
} {
  return slackOk({
    channel: { id: input.channelId ?? "D0TEST" },
  });
}

export function reactionsAddOk(): { ok: true } {
  return slackOk();
}

export function conversationsHistoryPage(
  input: {
    messages?: Array<Record<string, unknown>>;
    nextCursor?: string;
  } = {},
): {
  ok: true;
  messages: Array<Record<string, unknown>>;
  has_more: boolean;
  response_metadata: { next_cursor: string };
} {
  const nextCursor = input.nextCursor ?? "";
  return slackOk({
    messages: input.messages ?? [
      { ts: TEST_MESSAGE_TS, text: "hello", user: TEST_USER_ID },
    ],
    has_more: nextCursor.length > 0,
    response_metadata: {
      next_cursor: nextCursor,
    },
  });
}

export function conversationsRepliesPage(
  input: {
    messages?: Array<Record<string, unknown>> | undefined;
    nextCursor?: string;
    threadTs?: string;
  } = {},
): {
  ok: true;
  messages: Array<Record<string, unknown>>;
  has_more: boolean;
  response_metadata: { next_cursor: string };
} {
  const nextCursor = input.nextCursor ?? "";
  return slackOk({
    messages: input.messages ?? [
      {
        ts: input.threadTs ?? TEST_THREAD_TS,
        thread_ts: input.threadTs ?? TEST_THREAD_TS,
        user: TEST_USER_ID,
        text: "root",
      },
      {
        ts: slackTimestamp(1),
        thread_ts: input.threadTs ?? TEST_THREAD_TS,
        user: TEST_USER_ID,
        text: "reply",
      },
    ],
    has_more: nextCursor.length > 0,
    response_metadata: {
      next_cursor: nextCursor,
    },
  });
}

export function canvasesCreateOk(input: { canvasId?: string } = {}): {
  ok: true;
  canvas_id: string;
} {
  return slackOk({
    canvas_id: input.canvasId ?? TEST_CANVAS_ID,
  });
}

export function conversationsCanvasesCreateOk(
  input: { canvasId?: string } = {},
): { ok: true; canvas_id: string } {
  return canvasesCreateOk(input);
}

export function canvasesEditOk(): { ok: true } {
  return slackOk();
}

export function canvasesAccessSetOk(): { ok: true } {
  return slackOk();
}

export function slackListsCreateOk(
  input: {
    listId?: string;
    titleColumnId?: string;
    completedColumnId?: string;
    assigneeColumnId?: string;
    dueDateColumnId?: string;
  } = {},
): {
  ok: true;
  list_id: string;
  list_metadata: {
    schema: Array<{
      id: string;
      key: string;
      name: string;
      type: string;
      is_primary_column?: boolean;
    }>;
  };
} {
  return slackOk({
    list_id: input.listId ?? TEST_LIST_ID,
    list_metadata: {
      schema: [
        {
          id: input.titleColumnId ?? "COL_TITLE",
          key: "task",
          name: "Task",
          type: "text",
          is_primary_column: true,
        },
        {
          id: input.completedColumnId ?? "COL_DONE",
          key: "todo_completed",
          name: "Completed",
          type: "todo_completed",
        },
        {
          id: input.assigneeColumnId ?? "COL_ASSIGNEE",
          key: "todo_assignee",
          name: "Assignee",
          type: "todo_assignee",
        },
        {
          id: input.dueDateColumnId ?? "COL_DUE",
          key: "todo_due_date",
          name: "Due Date",
          type: "todo_due_date",
        },
      ],
    },
  });
}

export function slackListsItemsCreateOk(input: { itemId?: string } = {}): {
  ok: true;
  item: { id: string };
} {
  return slackOk({
    item: {
      id: input.itemId ?? "ROW_1",
    },
  });
}

export function slackListsItemsListPage(
  input: {
    items?: Array<Record<string, unknown>>;
    nextCursor?: string;
  } = {},
): {
  ok: true;
  items: Array<Record<string, unknown>>;
  response_metadata: { next_cursor: string };
} {
  return slackOk({
    items: input.items ?? [{ id: "ROW_1", fields: [] }],
    response_metadata: {
      next_cursor: input.nextCursor ?? "",
    },
  });
}

export function slackListsItemsUpdateOk(): { ok: true } {
  return slackOk();
}

export function filesInfoOk(
  input: {
    fileId?: string;
    permalink?: string;
    urlPrivate?: string;
    title?: string;
    name?: string;
    filetype?: string;
    mimetype?: string;
    size?: number;
  } = {},
): {
  ok: true;
  file: {
    id: string;
    permalink: string;
    url_private?: string;
    url_private_download?: string;
    title?: string;
    name?: string;
    filetype?: string;
    mimetype?: string;
    size?: number;
  };
} {
  const fileId = input.fileId ?? TEST_FILE_ID;
  return slackOk({
    file: {
      id: fileId,
      permalink: input.permalink ?? `https://example.invalid/files/${fileId}`,
      ...(input.urlPrivate
        ? {
            url_private: input.urlPrivate,
            url_private_download: input.urlPrivate,
          }
        : undefined),
      ...(input.title ? { title: input.title } : undefined),
      ...(input.name ? { name: input.name } : undefined),
      filetype: input.filetype ?? "quip",
      mimetype: input.mimetype ?? "text/plain",
      ...(input.size !== undefined ? { size: input.size } : undefined),
    },
  });
}

export function filesGetUploadUrlOk(
  input: { fileId?: string; uploadUrl?: string } = {},
): {
  ok: true;
  file_id: string;
  upload_url: string;
} {
  return slackOk({
    file_id: input.fileId ?? TEST_FILE_ID,
    upload_url:
      input.uploadUrl ??
      `https://files.slack.com/upload/v1/${input.fileId ?? TEST_FILE_ID}`,
  });
}

export function filesCompleteUploadOk(
  input: {
    files?: Array<Record<string, unknown>>;
  } = {},
): { ok: true; files: Array<Record<string, unknown>> } {
  return slackOk({
    files: input.files ?? [{ id: TEST_FILE_ID }],
  });
}

export function conversationsInfoOk(
  input: {
    channelId?: string;
    name?: string;
    isPrivate?: boolean;
    isIm?: boolean;
    isMpim?: boolean;
    isGroup?: boolean;
    isMember?: boolean;
    /** Shared with another organization (Slack Connect). */
    isExtShared?: boolean;
  } = {},
): {
  ok: true;
  channel: {
    id: string;
    name?: string;
    is_channel: boolean;
    is_private: boolean;
    is_im: boolean;
    is_mpim: boolean;
    is_group: boolean;
    is_ext_shared?: boolean;
    is_member?: boolean;
  };
} {
  const isPrivate = input.isPrivate ?? false;
  const isIm = input.isIm ?? false;
  const isMpim = input.isMpim ?? false;
  const isGroup = input.isGroup ?? false;
  return slackOk({
    channel: {
      id: input.channelId ?? TEST_CHANNEL_ID,
      ...(input.name ? { name: input.name } : undefined),
      is_channel: !isPrivate && !isIm && !isMpim && !isGroup,
      is_private: isPrivate,
      is_im: isIm,
      is_mpim: isMpim,
      is_group: isGroup,
      ...(input.isExtShared ? { is_ext_shared: true } : undefined),
      ...(typeof input.isMember === "boolean"
        ? { is_member: input.isMember }
        : undefined),
    },
  });
}

export function conversationsJoinOk(
  input: { channelId?: string; name?: string } = {},
): {
  ok: true;
  channel: { id: string; name?: string };
} {
  return slackOk({
    channel: {
      id: input.channelId ?? TEST_CHANNEL_ID,
      ...(input.name ? { name: input.name } : undefined),
    },
  });
}

export function conversationsMembersPage(
  input: { members?: string[]; nextCursor?: string } = {},
): {
  ok: true;
  members: string[];
  response_metadata: { next_cursor: string };
} {
  return slackOk({
    members: input.members ?? [],
    response_metadata: { next_cursor: input.nextCursor ?? "" },
  });
}

export function conversationsListPage(
  input: {
    channels?: Array<{
      id: string;
      name?: string;
      is_member?: boolean;
      is_private?: boolean;
      is_archived?: boolean;
    }>;
    nextCursor?: string;
  } = {},
): {
  ok: true;
  channels: Array<Record<string, unknown>>;
  response_metadata?: { next_cursor?: string };
} {
  const channels = input.channels ?? [
    {
      id: TEST_CHANNEL_ID,
      name: "general",
      is_member: true,
      is_private: false,
      is_archived: false,
    },
  ];
  return slackOk({
    channels,
    ...(input.nextCursor
      ? { response_metadata: { next_cursor: input.nextCursor } }
      : undefined),
  });
}

/**
 * Model https://docs.slack.dev/reference/methods/dnd.info/ for a bot token.
 * Slack returns 1 for both timestamps when Do Not Disturb is off.
 */
export function dndInfoOk(window?: { startMs: number; endMs: number }) {
  return slackOk({
    dnd_enabled: window !== undefined,
    next_dnd_start_ts: window ? Math.floor(window.startMs / 1000) : 1,
    next_dnd_end_ts: window ? Math.floor(window.endMs / 1000) : 1,
  });
}

/**
 * Model https://docs.slack.dev/reference/methods/users.getPresence/ for
 * another user: Slack returns only `presence`.
 */
export function usersGetPresenceOk(presence: "active" | "away" = "away") {
  return slackOk({ presence });
}

/** Model the bot fields from https://docs.slack.dev/reference/methods/bots.info/. */
export function botsInfoOk(
  input: {
    botId?: string | undefined;
    deleted?: boolean;
    userId?: string;
  } = {},
): { ok: true; bot: Record<string, unknown> } {
  return slackOk({
    bot: {
      id: input.botId ?? "B0TEST",
      app_id: "A0TEST",
      name: "test-bot",
      deleted: input.deleted ?? false,
      updated: 1700000000,
      ...(input.userId ? { user_id: input.userId } : undefined),
    },
  });
}

/** Model the user fields from https://docs.slack.dev/reference/methods/users.info/. */
export function usersInfoOk(
  input: {
    userId?: string | undefined;
    userName?: string;
    realName?: string;
    displayName?: string;
    title?: string;
    email?: string | undefined;
    statusText?: string;
    statusEmoji?: string;
    isBot?: boolean;
    deleted?: boolean;
    /** A multi-channel guest. */
    isRestricted?: boolean;
    tz?: string;
    /** Whether the person set their own photo instead of Slack's default. */
    isCustomImage?: boolean;
    fields?: Record<string, { value?: string; alt?: string; label?: string }>;
  } = {},
): {
  ok: true;
  user: Record<string, unknown>;
} {
  return slackOk({
    user: {
      id: input.userId ?? TEST_USER_ID,
      team_id: "T123",
      name: input.userName ?? "testuser",
      real_name: input.realName ?? "Test User",
      deleted: input.deleted ?? false,
      is_bot: input.isBot ?? false,
      is_restricted: input.isRestricted ?? false,
      is_ultra_restricted: false,
      tz: input.tz ?? "America/Los_Angeles",
      profile: {
        display_name: input.displayName ?? "Test User",
        real_name: input.realName ?? "Test User",
        title: input.title ?? "",
        email: input.email ?? "testuser@example.com",
        status_text: input.statusText ?? "",
        status_emoji: input.statusEmoji ?? "",
        image_512: `https://avatars.slack-edge.com/${input.userId ?? TEST_USER_ID}_512.png`,
        is_custom_image: input.isCustomImage ?? false,
        ...(input.fields ? { fields: input.fields } : undefined),
      },
    },
  });
}

export function usersLookupByEmailOk(
  input: {
    userId?: string;
    userName?: string;
    realName?: string;
    displayName?: string;
    email?: string;
    fields?: Record<string, { value?: string; alt?: string; label?: string }>;
  } = {},
): {
  ok: true;
  user: Record<string, unknown>;
} {
  return usersInfoOk({
    ...input,
    email: input.email ?? "testuser@example.com",
  });
}

export function usersListPage(
  input: {
    members?: Array<{
      id?: string;
      name?: string;
      realName?: string;
      displayName?: string;
      deleted?: boolean;
      isBot?: boolean;
      fields?: Record<string, { value?: string; alt?: string; label?: string }>;
    }>;
    nextCursor?: string;
  } = {},
): {
  ok: true;
  members: Array<Record<string, unknown>>;
  response_metadata: { next_cursor: string };
} {
  const members = (input.members ?? []).map((m) => ({
    id: m.id ?? TEST_USER_ID,
    name: m.name ?? "testuser",
    real_name: m.realName ?? "Test User",
    deleted: m.deleted ?? false,
    is_bot: m.isBot ?? false,
    profile: {
      display_name: m.displayName ?? m.name ?? "Test User",
      real_name: m.realName ?? "Test User",
      title: "",
      email: "",
      status_text: "",
      status_emoji: "",
      ...(m.fields ? { fields: m.fields } : undefined),
    },
  }));

  return slackOk({
    members,
    response_metadata: {
      next_cursor: input.nextCursor ?? "",
    },
  });
}
