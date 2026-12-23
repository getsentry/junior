import type { SlackActor, User, WebActor } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { JuniorSqlExecutor } from "@/db/db";
import { loadThreadSlackTenantIds } from "@/threads/sql/event-actor";
import { throwApiError } from "@/operations/http";
import {
  findUnreadInputsWhere,
  type SourcedUnreadInput,
} from "@/core/turn/inbox";
import { inputMessageId } from "@/turn-records/input-message";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";
import { isPersonInput } from "@/threads/kind-behavior";
import { storedMessageMetaReadSchema } from "@/threads/message-meta";
import { resolveMentions } from "@/chat/identities/mentions";
import type { ActorIdentity } from "@/chat/identities/schema/actor-identity";
import {
  type ThreadPendingMessage,
  type ThreadPendingMessagesReport,
} from "@/threads/schema/pending-messages";
import {
  createThreadAccessReader,
  type ThreadAccessReader,
} from "@/threads/access";
import { webActorUserIds } from "@/chat/credentials/legacy-web-actor-id";
import { listWebAuthorizations } from "@/threads/web-authorization";

function pendingActorIdentity(actor: SlackActor | WebActor): ActorIdentity {
  return {
    ...(actor.platform === "slack"
      ? {
          slackUserId: actor.userId,
          ...(actor.userName ? { slackUserName: actor.userName } : undefined),
        }
      : undefined),
    ...(actor.fullName ? { fullName: actor.fullName } : undefined),
    ...(actor.email ? { email: actor.email.toLowerCase() } : undefined),
  };
}

function projectPendingMessage(
  input: SourcedUnreadInput,
  canExposePayload: boolean,
): ThreadPendingMessage | undefined {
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
    actorIdentity: pendingActorIdentity(actor),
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
  app: Pick<BaseContext, "state">,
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
  app: Pick<BaseContext, "sql" | "state">,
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
  const projected = inputs.flatMap(
    (input) => projectPendingMessage(input, canExposePayload) ?? [],
  );
  const messages = await attachPendingMentions(app.sql, threadId, projected);

  return {
    ...(authorizations.length > 0 ? { authorizations } : undefined),
    threadId,
    generatedAt: new Date().toISOString(),
    messages,
  };
}

export async function requireThreadPendingMessages(
  app: Pick<BaseContext, "sql" | "state">,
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
