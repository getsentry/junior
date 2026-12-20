import { mapBounded } from "@/fan-out";
import { readMessageAttachments } from "@/chat/attachments/input";
import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { JuniorSqlExecutor } from "@/db/db";
import { loadThreadSlackTenantIds } from "@/threads/sql/event-actor";
import { slackDisplayText } from "@/chat/slack/message/content";
import { lookupSlackUser } from "@/chat/slack/user";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import { throwApiError } from "@/api/http";
import { findUnreadInputsWhere } from "@/core/turn/inbox";
import { compat__personInputMessages } from "@/turn-steps/compat__person-input-messages";
import { resolveMentions } from "@/api/mentions";
import { type ActorIdentity } from "./schema/thread";
import {
  type ThreadPendingMessage,
  type ThreadPendingMessagesReport,
} from "./schema/pending-messages";
import { createThreadAccessReader, type ThreadAccessReader } from "./access";
import { webActorUserIds } from "@/threads/legacy-web-actor-id";
import { listWebAuthorizations } from "@/threads/web-authorization";
import {
  legacyWebMailboxMetadataSchema,
  type LegacyWebMailboxMetadata,
} from "@/threads/web-mailbox";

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
): Promise<ThreadPendingMessage | undefined> {
  if (message.source === "web") {
    const metadata = legacyWebMailboxMetadataSchema.safeParse(
      message.input.metadata,
    );
    if (!metadata.success) return undefined;
    const text = message.input.text.trim();
    const attachments = readMessageAttachments(message.input.attachments);
    const { artifactComments } = message.input;
    if (!text && !attachments.length && !artifactComments) return undefined;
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
            ...(artifactComments ? { artifactComments } : undefined),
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
      metadata.data.message.raw,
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
  threadId: string,
  messages: ThreadPendingMessage[],
): Promise<ThreadPendingMessage[]> {
  if (!messages.some((message) => message.text?.includes("<@"))) {
    return messages;
  }
  const tenantId = (await loadThreadSlackTenantIds(executor, [threadId])).get(
    threadId,
  );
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

async function findViewerWebAuthorizations(
  app: Pick<AppContext, "state">,
  threadId: string,
  viewer: User,
) {
  const actorIds: readonly [string, string] = webActorUserIds(viewer);
  const byActor = await Promise.all(
    actorIds.map((actorId) =>
      listWebAuthorizations(app, { actorId, threadId }),
    ),
  );
  const byProvider = new Map(
    byActor
      .flat()
      .map((authorization) => [authorization.provider, authorization]),
  );
  return [...byProvider.values()].map((authorization) => ({
    authorizationUrl: authorization.authorizationUrl,
    completionText: authorization.completionText,
    label: authorization.label,
  }));
}

export async function readThreadPendingMessages(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  threadId: string,
  options: {
    readAccess?: ThreadAccessReader;
    viewer?: User | undefined;
  } = {},
): Promise<ThreadPendingMessagesReport | undefined> {
  const readAccess =
    options.readAccess ??
    createThreadAccessReader(app.sql.db(), options.viewer);
  const access = (await readAccess([threadId])).get(threadId);
  if (!access) return undefined;

  const canExposePayload = access.canViewPrivateContent;
  const isParticipant = access.isParticipant;
  const authorizations =
    isParticipant && options.viewer
      ? await findViewerWebAuthorizations(app, threadId, options.viewer)
      : [];

  const pendingMessages = compat__personInputMessages(
    threadId,
    await findUnreadInputsWhere({ executor: app.sql }, threadId),
  );
  const projectedMessages = await mapBounded(pendingMessages, (message) =>
    projectPendingMessage(app, message, canExposePayload),
  );
  const messages = await attachPendingMentions(
    app,
    app.sql,
    threadId,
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
    ...(authorizations.length > 0 ? { authorizations } : undefined),
    threadId,
    generatedAt: new Date().toISOString(),
    messages,
  };
}

export async function requireThreadPendingMessages(
  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,
  threadId: string,
  options: {
    readAccess?: ThreadAccessReader;
    viewer?: User | undefined;
  } = {},
): Promise<ThreadPendingMessagesReport> {
  const report = await readThreadPendingMessages(app, threadId, options);
  if (!report) throwApiError(404, "Thread not found.");
  return report;
}
