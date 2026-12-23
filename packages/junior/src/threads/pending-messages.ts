import { mapBounded } from "@/fan-out";
import type { SlackActor, User, WebActor } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { JuniorSqlExecutor } from "@/db/db";
import { loadThreadSlackTenantIds } from "@/threads/sql/event-actor";
import { lookupSlackUser } from "@/chat/slack/user";
import { throwApiError } from "@/operations/http";
import {
  findUnreadInputsWhere,
  type SourcedUnreadInput,
} from "@/core/turn/inbox";
import { inputMessageId } from "@/turn-steps/input-message";
import { turnInputPayloadSchema } from "@/turn-steps/input-payload";
import { isPersonInput } from "@/threads/kind-behavior";
import { storedMessageMetaReadSchema } from "@/threads/message-meta";
import { resolveMentions } from "@/api/mentions";
import { type ActorIdentity } from "./schema/thread";
import {
  type ThreadPendingMessage,
  type ThreadPendingMessagesReport,
} from "./schema/pending-messages";
import { createThreadAccessReader, type ThreadAccessReader } from "./access";
import { webActorUserIds } from "@/threads/legacy-web-actor-id";
import { listWebAuthorizations } from "@/threads/web-authorization";

async function pendingActorIdentity(
  app: Pick<AppContext, "config" | "slackUsers">,
  actor: SlackActor | WebActor,
): Promise<ActorIdentity> {
  if (actor.platform === "web") {
    return {
      ...(actor.email ? { email: actor.email } : undefined),
      ...(actor.fullName ? { fullName: actor.fullName } : undefined),
    };
  }
  const profile = await lookupSlackUser(app, actor.teamId, actor.userId);
  const slackUserName = profile?.userName ?? actor.userName;
  const fullName = profile?.fullName ?? actor.fullName;
  return {
    slackUserId: actor.userId,
    ...(slackUserName ? { slackUserName } : undefined),
    ...(fullName ? { fullName } : undefined),
    ...(profile?.email ? { email: profile.email.toLowerCase() } : undefined),
  };
}

async function projectPendingMessage(
  app: Pick<AppContext, "config" | "slackUsers">,
  input: SourcedUnreadInput,
  canExposePayload: boolean,
): Promise<ThreadPendingMessage | undefined> {
  if (!isPersonInput(input.source.kind)) return undefined;
  const payload = turnInputPayloadSchema.parse(input.payload);
  const { actor, artifactComments, storedAttachments: attachments } = payload;
  if (actor.platform !== "web" && actor.platform !== "slack") return undefined;
  const text = (payload.message?.text ?? payload.text).trim();
  if (!text && !attachments && !artifactComments) return undefined;
  const shown = {
    createdAt: input.sentAt.toISOString(),
    delivery: input.delivery === "steer" ? "interrupt" : input.delivery,
    inboundMessageId: input.idempotencyKey,
    messageId: inputMessageId(input),
    receivedAt: new Date(
      payload.receivedAtMs ?? input.receivedAt.getTime(),
    ).toISOString(),
    role: "user",
    source: actor.platform,
  } satisfies ThreadPendingMessage;
  if (!canExposePayload) return { ...shown, redacted: true };
  const [reviewItemChange] =
    storedMessageMetaReadSchema.parse(payload.message?.meta)
      ?.reviewItemChanges ?? [];
  return {
    ...shown,
    actorIdentity: await pendingActorIdentity(app, actor),
    ...(input.actorIdentityId
      ? { actorIdentityId: input.actorIdentityId }
      : undefined),
    text,
    ...(attachments ? { attachments } : undefined),
    ...(artifactComments ? { artifactComments } : undefined),
    ...(reviewItemChange ? { reviewItemChange } : undefined),
  };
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

export async function findViewerWebAuthorizations(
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
  return [
    ...new Map(
      byActor
        .flat()
        .map((authorization) => [
          authorization.authorizationUrl,
          authorization,
        ]),
    ).values(),
  ];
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

  const inputs = await findUnreadInputsWhere({ executor: app.sql }, threadId);
  const projected = await mapBounded(inputs, (input) =>
    projectPendingMessage(app, input, canExposePayload),
  );
  const messages = await attachPendingMentions(
    app,
    app.sql,
    threadId,
    projected.flatMap((message) => message ?? []),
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
