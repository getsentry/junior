/** Own the MCP view of one Thread, shared by the Thread tools. */
import * as z from "zod";
import { threadReportStatusSchema } from "@/threads/schema/status";
import {
  threadSurfaceSchema,
  isEventMessage,
  type ActorIdentity,
  type ThreadDetailReport,
  type ThreadReportEvent,
  type ThreadSummaryReport,
} from "@/threads/schema/thread";
import {
  MAX_INPUT_ATTACHMENTS,
  type MessageAttachment,
} from "@/chat/attachments/input";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { AVATAR_PATH_PREFIX } from "@/chat/identities/avatar";
import { logException } from "@/chat/logging";
import { objectTypeSchema, type User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { readThreadAuthors } from "@/threads/participants";
import { encodeThreadCursor } from "@/threads/cursor";
import { readThreadMessageEventSeq } from "@/threads/event-page";
import { readThreadPendingMessages } from "@/threads/pending-messages";
import type { AcceptedThreadMessage } from "@/threads/schema/create";
import { threadPendingMessageDeliverySchema } from "@/threads/schema/pending-messages";

/** MCP view of one Conversation. It omits dashboard-only fields. */
export const mcpThreadSchema = z
  .object({
    threadId: z.string(),
    title: z.string(),
    summary: z
      .string()
      .optional()
      .describe("What was asked and what happened, as of the last Turn."),
    status: threadReportStatusSchema.describe(
      "Its own work: `working` while a Turn runs or waits to start, `needs_input` while it waits on a person to sign in or answer, `failed` when its latest Turn failed, `stopped` after a stop, `done` when its work is done, and `idle` otherwise.",
    ),
    turnActive: z
      .boolean()
      .describe(
        "True while a Turn runs or waits to start, whatever `status` is. To follow a Thread, wait until it is false.",
      ),
    treeState: threadReportStatusSchema
      .optional()
      .describe(
        "The roll-up over this Thread and all its child agents: the first of `needs_input`, `failed`, `working`, or `idle` that one of them has, else `stopped` when this one is stopped, else `done`. Show this in a list, not `status`.",
      ),
    watching: z
      .boolean()
      .optional()
      .describe(
        "True when one of them has an active Watch or a pending Timer. It is not work.",
      ),
    surface: threadSurfaceSchema.describe(
      "Where it started: `slack`, `api` (the dashboard or MCP), `scheduler` (an automation), or `internal`.",
    ),
    channelName: z.string().optional().describe("Slack channel name."),
    locationUrl: z.string().optional().describe("Slack thread link."),
    startedAt: z.string(),
    lastSeenAt: z
      .string()
      .describe(
        "Time of the newest activity. archiveThreads takes this value.",
      ),
    archivedAt: z
      .string()
      .optional()
      .describe("Set when anyone archived it. Archive applies to everyone."),
    pinnedAt: z.string().optional().describe("Set when you pinned it."),
    url: z.string().optional().describe("Dashboard link."),
  })
  .strict();

type McpThread = z.output<typeof mcpThreadSchema>;

/** Map a Conversation summary to its MCP view. */
export function mcpThread(
  app: Pick<AppContext, "config">,
  summary: ThreadSummaryReport,
): McpThread {
  const { threadId } = summary;
  return {
    threadId,
    title: summary.displayTitle,
    summary: summary.summary,
    status: summary.status,
    turnActive: summary.turnActive,
    treeState: summary.treeState,
    watching: summary.watching,
    surface: summary.surface,
    channelName: summary.channelNameRedacted ? undefined : summary.channelName,
    locationUrl: summary.locationUrl,
    startedAt: summary.startedAt,
    lastSeenAt: summary.lastSeenAt,
    archivedAt: summary.archivedAt ?? undefined,
    pinnedAt: summary.pinnedAt ?? undefined,
    url: getDashboardThreadLink(app, summary.threadId),
  };
}

/** The outside work that one Conversation links to, such as pull requests. */
export const mcpLinkedWorkSchema = z
  .array(
    z
      .object({
        plugin: z.string(),
        key: z
          .string()
          .describe("With `plugin`, names this entry in a message's `cards`."),
        objectType: objectTypeSchema,
        label: z
          .string()
          .describe("Short reference, such as `getsentry/junior#35`."),
        title: z.string().optional(),
        status: z
          .string()
          .optional()
          .describe("Provider state, such as `open` or `merged`."),
        url: z.string(),
      })
      .strict(),
  )
  .describe("Outside work that the thread created or changed, newest first.");

/**
 * Map the Annotations of a Conversation detail to its linked work. An
 * Annotation without a link is left out. A link saved without an object type
 * takes the type of its sidebar Annotation, as the dashboard does.
 */
export function mcpLinkedWork(
  detail: Pick<ThreadDetailReport, "annotations" | "sidebarAnnotations">,
): z.output<typeof mcpLinkedWorkSchema> {
  return (detail.annotations ?? []).flatMap((annotation) => {
    if (!annotation.url) return [];
    const objectType =
      annotation.objectType ??
      detail.sidebarAnnotations?.find(
        (candidate) => candidate.key === annotation.key,
      )?.objectType ??
      "item";
    const title =
      annotation.kind === "object" && annotation.title !== annotation.label
        ? annotation.title
        : undefined;
    const status = annotation.kind === "object" ? annotation.status : undefined;
    return [
      {
        plugin: annotation.plugin,
        key: annotation.key,
        objectType,
        label: annotation.label,
        ...(title ? { title } : undefined),
        ...(status ? { status } : undefined),
        url: annotation.url,
      },
    ];
  });
}

/** Thread id param shared by the Thread tools. */
export const mcpThreadIdSchema = z
  .string()
  .min(1)
  .describe("Thread id from searchThreads or createThread.");

const mcpAttachmentsSchema = z
  .array(
    z
      .object({
        filename: z.string(),
        contentType: z.string(),
        bytes: z.number().int(),
      })
      .strict(),
  )
  .optional();

function mcpAttachments(
  attachments: readonly MessageAttachment[] | undefined,
): z.output<typeof mcpAttachmentsSchema> {
  return attachments?.length
    ? attachments.map(({ bytes, contentType, filename }) => ({
        bytes,
        contentType,
        filename,
      }))
    : undefined;
}

/** The people who wrote in one Conversation, by Identity id. */
export type McpAuthors = Readonly<Record<string, ActorIdentity>>;

// The name and photo of the person who wrote one Message. As in the
// dashboard transcript, the participant behind the Identity comes first,
// then the author that the Message stored.
function mcpAuthor(
  message: { actorIdentity?: ActorIdentity; actorIdentityId?: string },
  authors: McpAuthors,
): { author?: string; authorAvatarUrl?: string } {
  const identity =
    (message.actorIdentityId && authors[message.actorIdentityId]) ||
    message.actorIdentity;
  const author =
    identity?.fullName ?? identity?.slackUserName ?? identity?.email;
  const photo = identity?.avatarUrl;
  return {
    ...(author ? { author } : undefined),
    ...(photo?.startsWith(AVATAR_PATH_PREFIX)
      ? { authorAvatarUrl: photo }
      : undefined),
  };
}

const mcpAuthorAvatarUrlSchema = z
  .string()
  .optional()
  .describe("Path of the author's profile photo in this server's REST API.");

/** MCP view of one user or assistant Message. */
export const mcpMessageSchema = z
  .object({
    seq: z
      .number()
      .int()
      .describe("Position in the transcript. markThreadRead takes this value."),
    messageId: z
      .string()
      .describe(
        "For a message that you sent, the `messageId` that sendMessage or createThread returned.",
      ),
    createdAt: z.string(),
    role: z.enum(["assistant", "user"]),
    author: z.string().optional(),
    authorAvatarUrl: mcpAuthorAvatarUrlSchema,
    text: z.string(),
    attachments: mcpAttachmentsSchema,
    cards: z
      .array(z.object({ plugin: z.string(), key: z.string() }).strict())
      .optional()
      .describe(
        "Objects that the message shows as cards, by the `plugin` and `key` of a `linkedWork` entry from getThread.",
      ),
    events: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "How many Events delivered this Message, such as Watch Events. Its text is input for the agent, not chat. Omitted for chat messages.",
      ),
  })
  .strict();

/** One user or assistant Message in an MCP result. */
export type McpMessage = z.output<typeof mcpMessageSchema>;

/**
 * A Message as MCP clients get it: without the photo paths, cards, and Event
 * counts that only the REST API returns, for the iOS app.
 */
export const mcpAgentMessageSchema = mcpMessageSchema.omit({
  authorAvatarUrl: true,
  cards: true,
  events: true,
});

/** Drop the fields that only the REST API returns from one Message. */
export function mcpAgentMessage({
  authorAvatarUrl: _authorAvatarUrl,
  cards: _cards,
  events: _events,
  ...message
}: z.input<typeof mcpMessageSchema>): z.input<typeof mcpAgentMessageSchema> {
  return message;
}

/**
 * Keep the user and assistant Messages of a report event page, in order.
 * System Messages and Messages with no text, attachment, or card are left out.
 */
export function mcpMessages(
  events: readonly ThreadReportEvent[],
  authors: McpAuthors,
): McpMessage[] {
  return events.flatMap((event) => {
    const data = event.data;
    if (data.type !== "message" || data.role === "system") return [];
    const text = data.text ?? "";
    const attachments = mcpAttachments(data.attachments);
    if (!text && !attachments && !data.cards?.length) return [];
    return [
      {
        seq: event.seq,
        messageId: data.messageId,
        createdAt: event.createdAt,
        role: data.role,
        ...mcpAuthor(data, authors),
        text,
        ...(attachments ? { attachments } : undefined),
        ...(data.cards?.length
          ? { cards: data.cards.map(({ key, plugin }) => ({ key, plugin })) }
          : undefined),
        ...(isEventMessage(data)
          ? { events: data.events?.length || 1 }
          : undefined),
      },
    ];
  });
}

/** Message text param shared by the tools that send a message. */
export const mcpMessageTextSchema = z
  .string()
  .trim()
  .max(32_000)
  .describe("Message text. It can be empty when the message attaches files.");

/** Upload ids param shared by the tools that send a message. */
export const mcpUploadIdsSchema = z
  .array(z.string().min(1).max(64))
  .max(MAX_INPUT_ATTACHMENTS)
  .describe(
    "Files to attach: each `uploadId` from the REST API's `POST /api/attachment-uploads`, reserved with the same `idempotencyKey`.",
  );

/** Return why a send cannot form one Message, or nothing when it can. */
export function mcpSendInputError(input: {
  idempotencyKey?: string;
  message: string;
  uploadIds?: readonly string[];
}): string | undefined {
  if (!input.uploadIds?.length) {
    return input.message ? undefined : "Add a message or a file.";
  }
  // Uploads belong to one Message key, so a new random key cannot use them.
  return input.idempotencyKey
    ? undefined
    : "Pass the `idempotencyKey` that reserved the uploads.";
}

/**
 * Idempotency key param shared by the tools that send a message. A retry
 * with the same key sends nothing new.
 */
export const mcpIdempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "Reuse the same key to retry without sending the message twice. Omit it to send a new message.",
  );

/**
 * MCP view of one accepted user Message that no Turn has read yet. It is not
 * in the transcript, so it has no `seq`.
 */
const mcpPendingMessageSchema = z
  .object({
    messageId: z.string(),
    createdAt: z.string(),
    author: z.string().optional(),
    authorAvatarUrl: mcpAuthorAvatarUrlSchema,
    text: z.string(),
    attachments: mcpAttachmentsSchema,
    delivery: threadPendingMessageDeliverySchema.describe(
      "`defer` waits for the running turn to end. `interrupt` joins the running turn at its next safe step.",
    ),
  })
  .strict();

/** Pending Messages field shared by `getThread` and the send tools. */
export const mcpPendingMessagesSchema = z
  .array(mcpPendingMessageSchema)
  .describe(
    "Accepted messages that no turn has read yet, oldest first. A message leaves this list when a turn reads it.",
  );

/** Pending Messages as MCP clients get them: without photo paths. */
export const mcpAgentPendingMessagesSchema = z
  .array(mcpPendingMessageSchema.omit({ authorAvatarUrl: true }))
  .describe(
    "Accepted messages that no turn has read yet, oldest first. A message leaves this list when a turn reads it.",
  );

/** Drop the photo paths, which only the REST API returns. */
export function mcpAgentPendingMessages(
  messages: z.input<typeof mcpPendingMessagesSchema>,
): z.input<typeof mcpAgentPendingMessagesSchema> {
  return messages.map(
    ({ authorAvatarUrl: _authorAvatarUrl, ...message }) => message,
  );
}

/** Authorization that a parked Turn waits for. */
export const mcpAuthorizationSchema = z
  .object({
    label: z.string(),
    url: z.string(),
  })
  .strict()
  .describe(
    "Set when a turn waits for you to connect an account. Open `url` in a browser to continue.",
  );

type McpPendingWork = {
  pendingMessages: z.output<typeof mcpPendingMessagesSchema>;
  authorization?: z.output<typeof mcpAuthorizationSchema>;
};

/**
 * Read the Messages that wait for a Turn and the authorization that a parked
 * Turn waits for. The caller must check that `user` is a participant.
 */
export async function readMcpPendingWork(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  user: User,
  conversationId: string,
): Promise<McpPendingWork> {
  const report = await readThreadPendingMessages(app, conversationId, {
    viewer: user,
  });
  const messages = report?.messages ?? [];
  const authors = messages.some((message) => message.actorIdentityId)
    ? (await readThreadAuthors(app.sql.db(), conversationId)).authors
    : {};
  const pendingMessages = messages.flatMap((message) => {
    if (message.text === undefined) return [];
    const attachments = mcpAttachments(message.attachments);
    return [
      {
        messageId: message.messageId,
        createdAt: message.createdAt,
        ...mcpAuthor(message, authors),
        text: message.text,
        ...(attachments ? { attachments } : undefined),
        delivery: message.delivery,
      },
    ];
  });
  const authorization = report?.authorization;
  return {
    pendingMessages,
    ...(authorization
      ? {
          authorization: {
            label: authorization.label,
            url: authorization.authorizationUrl,
          },
        }
      : undefined),
  };
}

/**
 * Read pending work for a send result. The message already landed, so a
 * failed read drops these optional fields instead of turning the accepted
 * send into a tool error that a client may retry.
 */
async function readMcpPendingWorkAfterSend(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  user: User,
  conversationId: string,
): Promise<Partial<McpPendingWork>> {
  try {
    return await readMcpPendingWork(app, user, conversationId);
  } catch (error) {
    logException(error, "mcp.pending_work.read.failed", {
      "gen_ai.conversation.id": conversationId,
    });
    return {};
  }
}

/**
 * Read what a client needs to follow a sent Message: the pending work, a
 * cursor before the reply, and the dashboard link. `lastSeq` is the last
 * event seq before the send, or -1 for a new Thread.
 */
export async function readSentMessageFollowUp(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  user: User,
  accepted: AcceptedThreadMessage,
  lastSeq: number,
) {
  // A retry can come after a Turn read the message and replied. Start
  // before the message then, so the cursor does not skip the reply.
  const { messageId, threadId } = accepted;
  const messageSeq =
    accepted.status === "duplicate"
      ? await readThreadMessageEventSeq(app.sql, threadId, messageId)
      : undefined;
  return {
    ...(await readMcpPendingWorkAfterSend(app, user, threadId)),
    cursor: encodeThreadCursor(app, {
      conversationId: threadId,
      seq: messageSeq === undefined ? lastSeq : messageSeq - 1,
    }),
    url: getDashboardThreadLink(app, threadId),
  };
}

/** `cursor` result field shared by getConversation and the send tools. */
export const mcpCursorSchema = z
  .string()
  .describe(
    "Pass as `after` to getThread to read the messages that come after this point.",
  );

/** Result of a tool or route that sends a message. */
export const mcpAcceptedMessageSchema = {
  threadId: z.string(),
  messageId: z
    .string()
    .describe(
      "Id of your message in `pendingMessages`, and later in the transcript.",
    ),
  status: z
    .enum(["accepted", "duplicate"])
    .describe("`duplicate` when the idempotency key was already used."),
  pendingMessages: mcpPendingMessagesSchema
    .optional()
    .describe(
      "Accepted messages that no turn has read yet, oldest first. Missing when the read failed after your message was accepted; use getThread.",
    ),
  authorization: mcpAuthorizationSchema.optional(),
  cursor: mcpCursorSchema,
  url: z.string().optional().describe("Dashboard link."),
};

/** Result of an MCP tool that sends a message. */
export const mcpAgentAcceptedMessageSchema = {
  ...mcpAcceptedMessageSchema,
  pendingMessages: mcpAgentPendingMessagesSchema
    .optional()
    .describe(
      "Accepted messages that no turn has read yet, oldest first. Missing when the read failed after your message was accepted; use getThread.",
    ),
};
