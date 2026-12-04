import { mapBounded } from "@/chat/fan-out";
import { readMessageAttachments } from "@/chat/attachments/input";
import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { JuniorSqlExecutor } from "@/db/db";
import { loadConversationSlackTenantIds } from "@/chat/conversations/sql/event-actor";
import { parseContent } from "@/chat/slack/message/content";
import { lookupSlackUser } from "@/chat/slack/user";
import type { InboundMessage } from "@/chat/task-execution/store";
import { throwApiError } from "../http";
import { compat__pendingInboundMessages } from "./compat__pending-input";
import { resolveMentions } from "../mentions";
import { type ActorIdentity } from "../schema/conversation";
import {
  type ConversationPendingMessage,
  type ConversationPendingMessagesReport,
} from "../schema/conversation-pending-messages";
import {
  createConversationAccessReader,
  type ConversationAccessReader,
} from "./access";
import { webActorUserIds } from "@/chat/conversations/legacy-web-actor-id";
import { getWebAuthorization } from "@/chat/conversations/web-authorization";
import {
  legacyWebMailboxMetadataSchema,
  type LegacyWebMailboxMetadata,
} from "@/chat/conversations/web-mailbox";

const slackMailboxAuthorSchema = z
  .object({
    userId: z.string(),
    userName: z.string().optional(),
    fullName: z.string().optional(),
    isMe: z.boolean().optional(),
  })
  .passthrough();

const slackMailboxMessageSchema = z
  .object({
    author: slackMailboxAuthorSchema,
    id: z.string().min(1),
    raw: z.unknown().optional(),
  })
  .passthrough();

const slackMailboxMetadataSchema = z
  .object({
    message: slackMailboxMessageSchema,
    platform: z.literal("slack"),
  })
  .passthrough();

/**
 * Project Slack text the way the Turn stores it in history. The SDK text
 * turns `<@U123>` into a bare `@U123` or `@name`, which the dashboard
 * cannot render as a mention.
 */
function slackDisplayText(
  message: z.output<typeof slackMailboxMessageSchema>,
  sdkText: string,
): string {
  return parseContent({
    attachments: [],
    formatted: { type: "root", children: [] },
    raw: message.raw,
    text: sdkText,
  }).text;
}

function isoFromMs(value: number): string {
  return new Date(value).toISOString();
}

function actorIdentityFromWebMetadata(
  metadata: LegacyWebMailboxMetadata,
): ActorIdentity {
  return {
    email: metadata.authorEmail.trim().toLowerCase(),
    ...(metadata.authorFullName
      ? { fullName: metadata.authorFullName }
      : undefined),
  };
}

async function actorIdentityFromSlackMetadata(
  app: Pick<AppContext, "config" | "slackUsers">,
  metadata: z.output<typeof slackMailboxMetadataSchema>,
  teamId: string | undefined,
): Promise<ActorIdentity | undefined> {
  if (metadata.message.author.isMe === true) return undefined;
  const slackUserId = metadata.message.author.userId.trim();
  if (!slackUserId) return undefined;
  const profile = teamId
    ? await lookupSlackUser(app, teamId, slackUserId)
    : null;
  const slackUserName =
    profile?.userName?.trim() || metadata.message.author.userName?.trim();
  const fullName =
    profile?.fullName?.trim() || metadata.message.author.fullName?.trim();
  const email = profile?.email?.trim().toLowerCase();
  return {
    slackUserId,
    ...(slackUserName ? { slackUserName } : undefined),
    ...(fullName ? { fullName } : undefined),
    ...(email ? { email } : undefined),
  };
}

async function projectPendingMessage(
  app: Pick<AppContext, "config" | "slackUsers">,
  message: InboundMessage,
  canExposePayload: boolean,
): Promise<ConversationPendingMessage | undefined> {
  if (message.source === "web") {
    const metadata = legacyWebMailboxMetadataSchema.safeParse(
      message.input.metadata,
    );
    if (!metadata.success) return undefined;
    const text = message.input.text.trim();
    const attachments = readMessageAttachments(message.input.attachments);
    if (!text && !attachments.length) return undefined;
    return {
      createdAt: isoFromMs(message.createdAtMs),
      delivery: message.delivery,
      inboundMessageId: message.inboundMessageId,
      messageId: metadata.data.messageId,
      receivedAt: isoFromMs(message.receivedAtMs),
      role: "user",
      source: "web",
      ...(canExposePayload
        ? {
            actorIdentity: actorIdentityFromWebMetadata(metadata.data),
            text,
            ...(attachments.length ? { attachments } : undefined),
            ...(message.input.reviewItemChange
              ? { reviewItemChange: message.input.reviewItemChange }
              : undefined),
          }
        : { redacted: true as const }),
    };
  }

  if (message.source === "slack") {
    const metadata = slackMailboxMetadataSchema.safeParse(
      message.input.metadata,
    );
    if (!metadata.success) return undefined;
    if (metadata.data.message.author.isMe === true) return undefined;
    const text = slackDisplayText(
      metadata.data.message,
      message.input.text,
    ).trim();
    if (!text) return undefined;
    if (!canExposePayload) {
      return {
        createdAt: isoFromMs(message.createdAtMs),
        delivery: message.delivery,
        inboundMessageId: message.inboundMessageId,
        messageId: metadata.data.message.id,
        receivedAt: isoFromMs(message.receivedAtMs),
        redacted: true,
        role: "user",
        source: "slack",
      };
    }
    const actorIdentity = await actorIdentityFromSlackMetadata(
      app,
      metadata.data,
      message.destination?.platform === "slack"
        ? message.destination.teamId
        : undefined,
    );
    return {
      createdAt: isoFromMs(message.createdAtMs),
      delivery: message.delivery,
      inboundMessageId: message.inboundMessageId,
      messageId: metadata.data.message.id,
      receivedAt: isoFromMs(message.receivedAtMs),
      role: "user",
      source: "slack",
      ...(actorIdentity ? { actorIdentity } : undefined),
      ...(message.input.reviewItemChange
        ? { reviewItemChange: message.input.reviewItemChange }
        : undefined),
      text,
    };
  }

  return undefined;
}

async function attachPendingMentions(
  app: Pick<AppContext, "config" | "slackUsers" | "state">,
  executor: JuniorSqlExecutor,
  conversationId: string,
  messages: ConversationPendingMessage[],
): Promise<ConversationPendingMessage[]> {
  if (!messages.some((message) => message.text?.includes("<@"))) {
    return messages;
  }
  const tenantId = (
    await loadConversationSlackTenantIds(executor, [conversationId])
  ).get(conversationId);
  const mentions = await resolveMentions(
    app,
    executor,
    messages.map((message) => ({ tenantId, texts: [message.text] })),
  );
  return messages.map((message, index) =>
    mentions[index]!.length > 0
      ? { ...message, mentions: mentions[index] }
      : message,
  );
}

/** Read the viewer's pending authorization, also one saved before a deploy. */
async function findViewerWebAuthorization(
  app: Pick<AppContext, "state">,
  conversationId: string,
  viewer: User,
) {
  // The viewer has two actor ids, so read both at once. The current id wins.
  const actorIds: readonly [string, string] = webActorUserIds(viewer);
  const authorizations = await Promise.all(
    actorIds.map((actorId) =>
      getWebAuthorization(app, { actorId, conversationId }),
    ),
  );
  return authorizations.find((authorization) => authorization !== undefined);
}

/**
 * Read accepted mailbox messages that have not reached durable history yet.
 *
 * Returns only human-facing web and Slack rows. Internal mailbox work stays
 * hidden from the transcript.
 */
export async function readConversationPendingMessages(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  conversationId: string,
  options: {
    readAccess?: ConversationAccessReader;
    viewer?: User | undefined;
  } = {},
): Promise<ConversationPendingMessagesReport | undefined> {
  // A detail request passes its reader, so it reads access only once.
  const readAccess =
    options.readAccess ??
    createConversationAccessReader(app.sql.db(), options.viewer);
  // Access has an entry only for a stored Conversation.
  const access = (await readAccess([conversationId])).get(conversationId);
  if (!access) return undefined;

  const canExposePayload = access.canViewPrivateContent;
  const isParticipant = access.isParticipant;
  const authorization =
    isParticipant && options.viewer
      ? await findViewerWebAuthorization(app, conversationId, options.viewer)
      : undefined;

  const pendingMessages = await compat__pendingInboundMessages(
    app,
    conversationId,
  );
  const projectedMessages = await mapBounded(pendingMessages, (message) =>
    projectPendingMessage(app, message, canExposePayload),
  );
  const messages = await attachPendingMentions(
    app,
    app.sql,
    conversationId,
    projectedMessages.flatMap((message, index) => {
      if (!message) return [];
      const actorIdentityId = pendingMessages[index]!.input.authorIdentityId;
      return [
        canExposePayload && actorIdentityId
          ? { ...message, actorIdentityId }
          : message,
      ];
    }),
  );

  return {
    ...(authorization
      ? {
          authorization: {
            authorizationUrl: authorization.authorizationUrl,
            completionText: authorization.completionText,
            label: authorization.label,
          },
        }
      : undefined),
    conversationId,
    generatedAt: new Date().toISOString(),
    messages,
  };
}

/** Load pending mailbox messages or throw a standard API not-found error. */
export async function requireConversationPendingMessages(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  conversationId: string,
  options: {
    readAccess?: ConversationAccessReader;
    viewer?: User | undefined;
  } = {},
): Promise<ConversationPendingMessagesReport> {
  const report = await readConversationPendingMessages(
    app,
    conversationId,
    options,
  );
  if (!report) throwApiError(404, "Conversation not found.");
  return report;
}
