import * as z from "zod";
import { threadReportStatusSchema } from "@/threads/schema/status";
import {
  threadSurfaceSchema,
  isEventMessage,
  type ThreadDetailReport,
  type ThreadReportEvent,
  type ThreadSummaryReport,
} from "@/threads/schema/thread";
import type { ActorIdentity } from "@/chat/identities/schema/actor-identity";
import type { MessageAttachment } from "@/chat/attachments/input";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { AVATAR_PATH_PREFIX } from "@/chat/identities/avatar";
import { logException } from "@/chat/logging";
import { objectTypeSchema, type User } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { JuniorDatabase } from "@/db/db";
import { readThreadAuthors } from "@/threads/participants";
import { readMessageReactions } from "@/threads/reactions";
import { encodeThreadCursor } from "@/threads/cursor";
import { readThreadMessageEventSeq } from "@/threads/event-page";
import { readThreadPendingMessages } from "@/threads/actions/pending-messages";
import type { AcceptedThreadMessage } from "@/threads/schema/create";
import { threadPendingMessageDeliverySchema } from "@/threads/schema/pending-messages";
import { readAgentMessageText } from "@/chat/input-tags";
import { isAgentMessageEventType } from "@/chat/events/agent-event-type";
import {
  askItemIds,
  mcpQuestionSchema,
  questionChangeKind,
  type McpQuestion,
  type McpQuestions,
} from "@/threads/operations/mcp-questions";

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
    deliveryPaused: z
      .boolean()
      .optional()
      .describe(
        "True when its Slack replies are paused. Set only when updateThread can pause or resume them.",
      ),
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

export function mcpThread(
  app: Pick<BaseContext, "config">,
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
    deliveryPaused: summary.deliveryPaused,
    startedAt: summary.startedAt,
    lastSeenAt: summary.lastSeenAt,
    archivedAt: summary.archivedAt ?? undefined,
    pinnedAt: summary.pinnedAt ?? undefined,
    url: getDashboardThreadLink(app, summary.threadId),
  };
}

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

const mcpMessageAttachmentsSchema = mcpAttachmentsSchema.describe(
  "Files on the message. Files that the agent sent are an assistant message of their own, with no `text`.",
);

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

export type McpAuthors = Readonly<Record<string, ActorIdentity>>;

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
  .describe(
    "Path of the author's profile photo on this server. GET it with the same bearer token.",
  );

const mcpMessageFromSchema = z
  .object({
    text: z.string().describe("The message without its wrapper."),
    author: z
      .string()
      .optional()
      .describe("The person who the sending agent works for."),
    thread: z
      .object({ threadId: z.string(), title: z.string() })
      .strict()
      .optional()
      .describe("The sending Thread. Omitted when you cannot read it."),
  })
  .strict()
  .optional()
  .describe("Set when another agent sent this message.");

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
    attachments: mcpMessageAttachmentsSchema,
    reactions: z
      .array(z.string())
      .optional()
      .describe(
        "Emoji alias names that the agent reacted to the message with, such as `thumbsup`.",
      ),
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
    from: mcpMessageFromSchema,
    questions: z
      .array(mcpQuestionSchema)
      .optional()
      .describe(
        "Questions that the agent asked, with their answers. `text` repeats them for an app that cannot show them.",
      ),
    questionChange: z
      .object({
        kind: z.enum(["answered", "dismissed", "taken"]),
        question: mcpQuestionSchema,
      })
      .strict()
      .optional()
      .describe("Set when the author answered, dismissed, or took a question."),
  })
  .strict();

export type McpMessage = z.output<typeof mcpMessageSchema>;

export async function withMcpReactions(
  db: JuniorDatabase,
  threadId: string,
  messages: McpMessage[],
): Promise<McpMessage[]> {
  const reactions = await readMessageReactions(
    db,
    threadId,
    messages.map((message) => message.messageId),
  );
  return messages.map((message) => {
    const emojis = reactions.get(message.messageId);
    return emojis ? { ...message, reactions: emojis } : message;
  });
}

export const mcpToolMessageSchema = z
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
    text: z.string(),
    attachments: mcpMessageAttachmentsSchema,
    reactions: z
      .array(z.string())
      .optional()
      .describe(
        "Emoji alias names that the agent reacted to the message with, such as `thumbsup`.",
      ),
  })
  .strict();

type McpToolMessage = z.output<typeof mcpToolMessageSchema>;

function mcpToolMessage(message: McpMessage): McpToolMessage {
  return {
    seq: message.seq,
    messageId: message.messageId,
    createdAt: message.createdAt,
    role: message.role,
    ...(message.author ? { author: message.author } : undefined),
    text: message.text,
    ...(message.attachments ? { attachments: message.attachments } : undefined),
    ...(message.reactions ? { reactions: message.reactions } : undefined),
  };
}

export function mcpToolMessages(
  messages: readonly McpMessage[],
): McpToolMessage[] {
  return messages
    .filter(
      (message) => !message.questions && (message.text || message.attachments),
    )
    .map(mcpToolMessage);
}

export function mcpMessages(
  events: readonly ThreadReportEvent[],
  authors: McpAuthors,
  questions: McpQuestions = new Map(),
): McpMessage[] {
  return events.flatMap((event): McpMessage[] => {
    const data = event.data;
    if (data.type === "tool_calls") {
      const asked = askedQuestions(data, questions);
      return asked.length
        ? [
            {
              seq: event.seq,
              messageId: `questions:${event.seq}`,
              createdAt: event.createdAt,
              role: "assistant",
              text: asked.map(questionText).join("\n\n"),
              questions: asked,
            },
          ]
        : [];
    }
    if (data.type === "attachments_delivered") {
      return [
        {
          seq: event.seq,
          messageId: `files:${event.seq}`,
          createdAt: event.createdAt,
          role: "assistant",
          text: "",
          attachments: mcpAttachments(data.attachments),
        },
      ];
    }
    if (data.type !== "message" || data.role === "system") return [];
    const from = agentMessageFrom(event);
    const text = data.text ?? "";
    const attachments = mcpAttachments(data.attachments);
    if (!text && !attachments && !data.cards?.length) return [];
    const [change] = data.reviewItemChanges ?? [];
    const changed = change && questions.get(change.reviewItemId);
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
        ...(from ? { from } : undefined),
        ...(changed
          ? {
              questionChange: {
                kind: questionChangeKind(change.kind),
                question: changed,
              },
            }
          : undefined),
      },
    ];
  });
}

export function lastMcpReply(
  events: readonly ThreadReportEvent[],
  authors: McpAuthors,
): McpMessage | undefined {
  const messages = mcpMessages(events, authors).filter(
    ({ role }) => role === "assistant",
  );
  const newest = messages.at(-1);
  if (!newest) return undefined;
  const turnStarts = events.filter(
    ({ data, seq }) =>
      data.type === "turn_lifecycle" &&
      data.state === "started" &&
      seq < newest.seq,
  );
  const startSeq = turnStarts.at(-1)?.seq ?? -1;
  const turn = messages.filter(({ seq }) => seq > startSeq);
  const reply = turn.filter(({ cards, text }) => text || cards).at(-1);
  const attachments = turn.flatMap((message) => message.attachments ?? []);
  return {
    ...(reply ?? newest),
    ...(attachments.length ? { attachments } : undefined),
  };
}

function askedQuestions(
  data: Extract<ThreadReportEvent["data"], { type: "tool_calls" }>,
  questions: McpQuestions,
): McpQuestion[] {
  return askItemIds(data).flatMap((id) => {
    const question = questions.get(id);
    return question ? [question] : [];
  });
}

function questionText(question: McpQuestion): string {
  return [
    question.title,
    ...(question.text ? [question.text] : []),
    ...question.fields.map((field) =>
      [
        field.question ?? field.label,
        ...(field.options ?? []).map((option) => `- ${option.label}`),
      ].join("\n"),
    ),
  ].join("\n\n");
}

function agentMessageFrom(
  event: ThreadReportEvent,
): z.output<typeof mcpMessageFromSchema> {
  const { data } = event;
  if (
    data.type !== "message" ||
    !data.eventType ||
    !isAgentMessageEventType(data.eventType)
  ) {
    return undefined;
  }
  const text = data.text && readAgentMessageText(data.text);
  if (!text) return undefined;
  const peer = event.agentMessagePeers?.find(
    (candidate) => candidate.threadId === data.eventIdentifier,
  );
  const author =
    peer?.actor?.fullName ?? peer?.actor?.slackUserName ?? peer?.actor?.email;
  return {
    text,
    ...(author ? { author } : undefined),
    ...(peer
      ? { thread: { threadId: peer.threadId, title: peer.title } }
      : undefined),
  };
}

export const mcpMessageTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(32_000)
  .describe("Message text.");

export const mcpIdempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "Reuse the same key to retry without sending the message twice. Omit it to send a new message.",
  );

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

const pendingMessagesDescription =
  "Accepted messages that no turn has read yet, oldest first. A message leaves this list when a turn reads it.";

export const mcpPendingMessagesSchema = z
  .array(mcpPendingMessageSchema)
  .describe(pendingMessagesDescription);

type McpPendingMessage = z.output<typeof mcpPendingMessageSchema>;

const mcpToolPendingMessageSchema = z
  .object({
    messageId: z.string(),
    createdAt: z.string(),
    author: z.string().optional(),
    text: z.string(),
    attachments: mcpAttachmentsSchema,
    delivery: threadPendingMessageDeliverySchema.describe(
      "`defer` waits for the running turn to end. `interrupt` joins the running turn at its next safe step.",
    ),
  })
  .strict();

export const mcpToolPendingMessagesSchema = z
  .array(mcpToolPendingMessageSchema)
  .describe(pendingMessagesDescription);

type McpToolPendingMessage = z.output<typeof mcpToolPendingMessageSchema>;

export function mcpToolPendingMessage(
  message: McpPendingMessage,
): McpToolPendingMessage {
  return {
    messageId: message.messageId,
    createdAt: message.createdAt,
    ...(message.author ? { author: message.author } : undefined),
    text: message.text,
    ...(message.attachments ? { attachments: message.attachments } : undefined),
    delivery: message.delivery,
  };
}

export const mcpAuthorizationsSchema = z
  .array(
    z
      .object({
        label: z.string(),
        url: z.string(),
      })
      .strict(),
  )
  .min(1)
  .describe(
    "Set when a turn waits for you to connect accounts, one entry for each account. Open each `url` in a browser to continue.",
  );

type McpPendingWork = {
  pendingMessages: z.output<typeof mcpPendingMessagesSchema>;
  authorizations?: z.output<typeof mcpAuthorizationsSchema>;
};

export async function readMcpPendingWork(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  user: User,
  threadId: string,
): Promise<McpPendingWork> {
  const report = await readThreadPendingMessages(app, threadId, {
    viewer: user,
  });
  const messages = report?.messages ?? [];
  const authors = messages.some((message) => message.actorIdentityId)
    ? (await readThreadAuthors(app.sql.db(), threadId)).authors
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
  const authorizations = report?.authorizations?.map(
    ({ label, authorizationUrl }) => ({ label, url: authorizationUrl }),
  );
  return {
    pendingMessages,
    ...(authorizations ? { authorizations } : undefined),
  };
}

async function readMcpPendingWorkAfterSend(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  user: User,
  threadId: string,
): Promise<Partial<McpPendingWork>> {
  try {
    return await readMcpPendingWork(app, user, threadId);
  } catch (error) {
    logException(error, "mcp.pending_work.read.failed", {
      "gen_ai.conversation.id": threadId,
    });
    return {};
  }
}

export async function readSentMessageFollowUp(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  user: User,
  accepted: AcceptedThreadMessage,
  lastSeq: number,
) {
  const { messageId, threadId } = accepted;
  const messageSeq =
    accepted.status === "duplicate"
      ? await readThreadMessageEventSeq(app.sql, threadId, messageId)
      : undefined;
  return {
    ...(await readMcpPendingWorkAfterSend(app, user, threadId)),
    cursor: encodeThreadCursor(app, {
      threadId,
      seq: messageSeq === undefined ? lastSeq : messageSeq - 1,
    }),
    url: getDashboardThreadLink(app, threadId),
  };
}

export const mcpCursorSchema = z
  .string()
  .describe(
    "Pass as `after` to getThread to read the messages that come after this point.",
  );

const acceptedPendingMessagesDescription =
  "Accepted messages that no turn has read yet, oldest first. Missing when the read failed after your message was accepted; use getThread.";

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
    .describe(acceptedPendingMessagesDescription),
  authorizations: mcpAuthorizationsSchema.optional(),
  cursor: mcpCursorSchema,
  url: z.string().optional().describe("Dashboard link."),
};

export const mcpToolAcceptedMessageSchema = z.object({
  ...mcpAcceptedMessageSchema,
  pendingMessages: mcpToolPendingMessagesSchema
    .optional()
    .describe(acceptedPendingMessagesDescription),
});

export function mcpToolAcceptedMessage<
  T extends { pendingMessages?: McpPendingMessage[] },
>({
  pendingMessages,
  ...accepted
}: T): Omit<T, "pendingMessages"> & {
  pendingMessages?: McpToolPendingMessage[];
} {
  return {
    ...accepted,
    ...(pendingMessages
      ? { pendingMessages: pendingMessages.map(mcpToolPendingMessage) }
      : undefined),
  };
}
