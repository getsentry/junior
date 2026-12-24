import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { MessageAttachment } from "@/chat/attachments/input";
import { checkExclusiveInput } from "@/core/turn/inbox";
import { mapBounded } from "@/fan-out";
import { storeAttachment } from "@/chat/attachments/store";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  recordAttachmentUploads,
  type VerifiedAttachmentUpload,
} from "@/chat/attachments/uploads";
import { createHash } from "node:crypto";
import type { StateAdapter } from "chat";
import { createWebSource, type Destination } from "@sentry/junior-plugin-api";
import type { ThreadPrivacy } from "@/records/thread-values";
import type { WebActor } from "@/chat/actor";
import type { StoredSlackActor } from "@/records/slack-actor";
import type { Thread, ThreadStore } from "@/threads/store";
import type { TopLevelThreadKind } from "@/records/thread-values";
import { getActiveTraceContext } from "@/chat/logging";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import type { AgentInput } from "@/turn-inputs/inbound-message";
import { buildDeterministicTurnId } from "@/chat/state/turn-id";
import {
  type InboundMessage,
  type InboundMessageDelivery,
} from "@/turn-inputs/inbound-message";
import {
  appendAndEnqueueInboundMessage,
  appendAndEnqueueExclusiveInboundMessage,
} from "@/turn-inputs/inbound-append";
import { resolveThreadDestination } from "@/threads/destination";
import { sameDestination } from "@/chat/destination";
import type { ArtifactComments } from "@/threads/artifact-comments";
import { webMessageId } from "@/threads/web-message-id";
import { isThread, isTopLevel } from "@/threads/kind-behavior";

type EnqueueOptions = {
  attachmentStorage?: AttachmentStorage;
  threadStore?: ThreadStore | undefined;
  nowMs?: number;
  state?: StateAdapter;
};

export interface CreateThreadInput {
  actor: WebActor;
  artifactComments?: ArtifactComments | undefined;
  message: string;
  uploads?: VerifiedAttachmentUpload[];
  idempotencyKey: string;
  title?: string;
  visibility?: ThreadPrivacy;
  spaceRootThreadId?: string;
}

export interface AppendWebMessageInput {
  actor: WebActor;
  artifactComments?: ArtifactComments | undefined;
  authorIdentityId?: string | undefined;
  conversation?: Thread | undefined;
  threadId: string;
  delivery?: InboundMessageDelivery | undefined;
  message: string;
  files?: { data: Buffer; filename: string; mimeType: string }[] | undefined;
  uploads?: VerifiedAttachmentUpload[] | undefined;
  idempotencyKey: string;
  reviewItemChange?: AgentInput["reviewItemChange"];
  runtimeInput?: AgentInput["runtimeInput"];
  rootTitle?: string;
  rootVisibility?: ThreadPrivacy;
  spaceRootThreadId?: string;
}

export interface WebMessageAccepted {
  threadId: string;
  messageId: string;
  status: "accepted" | "duplicate";
}

export type WebMessageResult =
  | WebMessageAccepted
  | { threadId: string; messageId: string; status: "active" };

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function stableHex(...parts: string[]): string {
  return createHash("sha256")
    .update(parts.join("\u0000"))
    .digest("hex")
    .slice(0, 24);
}

export function createThreadId(args: {
  actorEmail: string;
  idempotencyKey: string;
}): string {
  return `local:web:${stableHex(
    normalizeEmail(args.actorEmail),
    args.idempotencyKey,
  )}`;
}

export function threadTurnIdForMessage(messageId: string): string {
  return buildDeterministicTurnId(messageId);
}

/*
 * TODO(dcramer): Remove this StoredSlackActor conversion after Thread actor
 * storage accepts web Actors directly.
 */
function storedActorFromWeb(actor: WebActor): StoredSlackActor {
  return {
    ...(actor.email ? { email: normalizeEmail(actor.email) } : undefined),
    ...(actor.fullName ? { fullName: actor.fullName } : undefined),
  };
}

export function acceptsWebMessages(
  thread: Pick<Thread, "threadId" | "destination" | "kind" | "parentThreadId">,
): boolean {
  if (!isTopLevel(thread)) return isThread(thread);
  const { threadId, destination } = thread;
  if (destination?.platform === "slack") return true;
  return destination?.platform === "local" && threadId.startsWith("local:web:");
}

export function buildWebInboundMessage(args: {
  actor: WebActor;
  artifactComments?: ArtifactComments | undefined;
  authorIdentityId?: string | undefined;
  threadId: string;
  createdAtMs?: number;
  delivery?: InboundMessageDelivery | undefined;
  destination?: Destination | undefined;
  message: string;
  attachments?: MessageAttachment[];
  messageId: string;
  nowMs?: number;
  reviewItemChange?: AgentInput["reviewItemChange"];
  runtimeInput?: AgentInput["runtimeInput"];
}): InboundMessage {
  const text = args.message.trim();
  if (!text && !args.attachments?.length && !args.artifactComments) {
    throw new Error("Web Message must not be empty");
  }
  if (!args.actor.email) {
    throw new Error("Web Actor requires a verified email");
  }
  const nowMs = args.nowMs ?? Date.now();
  const traceContext = getActiveTraceContext();
  return {
    threadId: args.threadId,
    createdAtMs: args.createdAtMs ?? nowMs,
    delivery: args.delivery ?? "defer",
    /*
     * TODO(dcramer): Remove InboundMessage.destination after workers read the
     * Thread Location and no mailbox reader requires Destination.
     */
    ...(args.destination ? { destination: args.destination } : undefined),
    inboundMessageId: args.messageId,
    input: {
      actor: { ...args.actor, email: normalizeEmail(args.actor.email) },
      ...(args.authorIdentityId
        ? { authorIdentityId: args.authorIdentityId }
        : undefined),
      text,
      ...(args.attachments?.length
        ? { attachments: args.attachments }
        : undefined),
      ...(args.artifactComments
        ? { artifactComments: args.artifactComments }
        : undefined),
      ...(args.reviewItemChange
        ? { reviewItemChange: args.reviewItemChange }
        : undefined),
      ...(args.runtimeInput ? { runtimeInput: args.runtimeInput } : undefined),
    },
    receivedAtMs: nowMs,
    /*
     * TODO(dcramer): Replace this string after deployed mailbox readers and
     * writers use a complete web Source.
     */
    source: "web",
    ...(traceContext ? { traceContext } : undefined),
  };
}

export async function recordWebThreadActivity(
  app: Pick<ThreadsContext, "stores">,
  args: {
    actor: WebActor;
    threadId: string;
    threadStore?: ThreadStore | undefined;
    existing?: Thread | undefined;
    nowMs: number;
    rootTitle?: string;
    rootVisibility?: ThreadPrivacy;
    rootKind?: TopLevelThreadKind;
    spaceRootThreadId?: string;
  },
): Promise<Destination | undefined> {
  const store = args.threadStore ?? app.stores.threads;
  let existing =
    args.existing ?? (await store.get({ threadId: args.threadId }));
  if (!existing && args.spaceRootThreadId) {
    await store.createChild({
      childThreadId: args.threadId,
      kind: "thread",
      nowMs: args.nowMs,
      parentThreadId: args.spaceRootThreadId,
      source: "web",
      ...(args.rootTitle ? { title: args.rootTitle } : undefined),
    });
    existing = await store.get({ threadId: args.threadId });
  }
  const destination = resolveThreadDestination({
    threadId: args.threadId,
    existing: existing?.destination,
  });
  const isNewRoot = !existing;
  const visibility = args.rootVisibility === "private" ? "private" : "public";
  const source = isNewRoot
    ? createWebSource(args.threadId, visibility)
    : undefined;
  await store.recordActivity({
    threadId: args.threadId,
    /*
     * TODO(dcramer): Remove the Thread destination write after all readers use
     * its stored Location. A stored Destination is not resent: Continue in
     * Slack may replace it after the read above.
     */
    ...(existing?.destination ? undefined : { destination }),
    nowMs: args.nowMs,
    ...(existing ? { activityAtMs: existing.lastActivityAtMs } : undefined),
    actor: storedActorFromWeb(args.actor),
    /*
     * TODO(dcramer): Remove the Thread source and sessionSource writes after
     * every Turn stores Source and all resume readers use that Turn fact.
     */
    ...(isNewRoot ? { source: "web" as const } : undefined),
    ...(source ? { sessionSource: source } : undefined),
    ...(isNewRoot && args.rootTitle ? { title: args.rootTitle } : undefined),
    ...(isNewRoot ? { visibility } : undefined),
    ...(isNewRoot && args.rootKind ? { kind: args.rootKind } : undefined),
  });
  return existing && !isTopLevel(existing) ? undefined : destination;
}

export async function createAndEnqueueThread(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  input: CreateThreadInput,
  options: EnqueueOptions,
): Promise<WebMessageAccepted> {
  if (!input.actor.email) {
    throw new Error("Web Actor requires a verified email");
  }
  const threadId = createThreadId({
    actorEmail: input.actor.email,
    idempotencyKey: input.idempotencyKey,
  });
  return await appendAndEnqueueWebMessage(
    app,
    {
      actor: input.actor,
      threadId,
      idempotencyKey: input.idempotencyKey,
      message: input.message,
      artifactComments: input.artifactComments,
      uploads: input.uploads,
      ...(input.title ? { rootTitle: input.title } : undefined),
      rootVisibility: input.visibility === "private" ? "private" : "public",
      ...(input.spaceRootThreadId
        ? { spaceRootThreadId: input.spaceRootThreadId }
        : undefined),
    },
    options,
  );
}

export function appendAndEnqueueWebMessage(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  input: AppendWebMessageInput,
  options: EnqueueOptions & { exclusive: true },
): Promise<WebMessageResult>;
export function appendAndEnqueueWebMessage(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  input: AppendWebMessageInput,
  options: EnqueueOptions,
): Promise<WebMessageAccepted>;
export async function appendAndEnqueueWebMessage(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  input: AppendWebMessageInput,
  options: EnqueueOptions & { exclusive?: boolean },
): Promise<WebMessageResult> {
  const text = input.message.trim();
  if (
    !text &&
    !input.uploads?.length &&
    !input.files?.length &&
    !input.artifactComments
  ) {
    throw new Error("Web Message must not be empty");
  }
  if (!input.actor.email) {
    throw new Error("Web Actor requires a verified email");
  }
  const nowMs = options.nowMs ?? Date.now();
  const messageId = await webMessageId({
    threadId: input.threadId,
    idempotencyKey: input.idempotencyKey,
  });
  const destination = await recordWebThreadActivity(app, {
    actor: input.actor,
    threadId: input.threadId,
    threadStore: options.threadStore,
    existing: input.conversation,
    nowMs,
    ...(input.rootTitle && { rootTitle: input.rootTitle }),
    ...(input.rootVisibility && { rootVisibility: input.rootVisibility }),
    ...(input.spaceRootThreadId && {
      spaceRootThreadId: input.spaceRootThreadId,
    }),
  });
  let attachments: MessageAttachment[] = [];
  if (input.uploads?.length) {
    if (!options.attachmentStorage)
      throw new Error("Attachment storage is unavailable.");
    attachments = await recordAttachmentUploads({
      threadId: input.threadId,
      db: app.sql,
      nowMs,
      storage: options.attachmentStorage,
      uploads: input.uploads,
    });
  }
  if (input.files?.length) {
    if (
      options.exclusive &&
      (await checkExclusiveInput(
        { executor: app.sql },
        { threadId: input.threadId, idempotencyKey: messageId },
      )) === "active"
    ) {
      return { threadId: input.threadId, messageId, status: "active" };
    }
    const storage = options.attachmentStorage;
    if (!storage) throw new Error("Attachment storage is unavailable.");
    attachments.push(
      ...(await mapBounded(input.files, async (file) => {
        const { id } = await storeAttachment({
          threadId: input.threadId,
          db: app.sql,
          file,
          nowMs,
          storage,
        });
        return {
          id,
          filename: file.filename,
          contentType: file.mimeType,
          bytes: file.data.byteLength,
        };
      })),
    );
  }
  const enqueue = options.exclusive
    ? appendAndEnqueueExclusiveInboundMessage
    : appendAndEnqueueInboundMessage;
  const authorIdentityId =
    input.authorIdentityId ??
    (await resolveActorIdentityId(app, app.sql, input.actor));
  const enqueueTo = (destination: Destination | undefined) =>
    enqueue(app, {
      message: buildWebInboundMessage({
        actor: input.actor,
        authorIdentityId,
        threadId: input.threadId,
        delivery: input.delivery,
        destination,
        message: text,
        attachments,
        artifactComments: input.artifactComments,
        messageId,
        nowMs,
        reviewItemChange: input.reviewItemChange,
        runtimeInput: input.runtimeInput,
      }),
      threadStore: options.threadStore,
    });
  let result: Awaited<ReturnType<typeof enqueueTo>>;
  try {
    result = await enqueueTo(destination);
  } catch (error) {
    if (!destination) throw error;
    const stored = await (options.threadStore ?? app.stores.threads).get({
      threadId: input.threadId,
    });
    const current = resolveThreadDestination({
      threadId: input.threadId,
      existing: stored?.destination,
    });
    if (sameDestination(current, destination)) throw error;
    result = await enqueueTo(current);
  }
  const status = result.status === "appended" ? "accepted" : result.status;
  return {
    threadId: input.threadId,
    messageId,
    status,
  };
}
