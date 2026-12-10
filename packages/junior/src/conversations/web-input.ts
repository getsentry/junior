/** Store web input in a Conversation mailbox. */
import type { AppContext } from "@/app/context-types";
import type { MessageAttachment } from "@/chat/attachments/input";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  recordAttachmentUploads,
  type VerifiedAttachmentUpload,
} from "@/chat/attachments/uploads";
import { createHash } from "node:crypto";
import type { StateAdapter } from "chat";
import {
  createWebSource,
  type Destination,
  type User,
} from "@sentry/junior-plugin-api";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import { type StoredSlackActor, type WebActor } from "@/chat/actor";
import type {
  Conversation,
  ConversationStore,
  TopLevelConversationKind,
} from "@/conversations/store";
import type { LegacyWebMailboxMetadata } from "@/conversations/web-mailbox";
import { getActiveTraceContext } from "@/chat/logging";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import { buildDeterministicTurnId } from "@/chat/state/turn-id";
import {
  appendAndEnqueueInboundMessage,
  appendAndEnqueueExclusiveInboundMessage,
  type InboundMessage,
  type InboundMessageDelivery,
} from "@/chat/task-execution/store";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { resolveConversationDestination } from "@/conversations/destination";
import { sameDestination } from "@/chat/destination";
import type { ArtifactComments } from "@/artifacts/comments";
import { webMessageId } from "./web-message-id";
import { isThread, isTopLevel } from "@/conversations/kind-behavior";

type EnqueueOptions = {
  attachmentStorage?: AttachmentStorage;
  conversationStore?: ConversationStore | undefined;
  nowMs?: number;
  queue: ConversationWorkQueue;
  state?: StateAdapter;
};

/** Input for a new Conversation from web input. */
export interface CreateConversationInput {
  actor: WebActor;
  /** Comments on selections in an artifact's dev preview. */
  artifactComments?: ArtifactComments | undefined;
  message: string;
  /** Checked uploads of the first message. */
  uploads?: VerifiedAttachmentUpload[];
  /** Client-supplied idempotency key for the first message. */
  idempotencyKey: string;
  /** Saved title. Title generation runs only when it is omitted. */
  title?: string;
  /** New roots default public. Continues never rewrite visibility. */
  visibility?: ConversationPrivacy;
  /**
   * Root of the Space that the new Conversation starts in, as the root's
   * child. The caller checks that the person may use the Space.
   */
  spaceRootConversationId?: string;
}

/** Input for one web Message. */
export interface AppendWebMessageInput {
  actor: WebActor;
  /** Comments on selections in an artifact's dev preview. */
  artifactComments?: ArtifactComments | undefined;
  /** Identity of `actor`, when the caller already resolved it. */
  authorIdentityId?: string | undefined;
  /** The Conversation as the caller just read it, so it is not read again. */
  conversation?: Conversation | undefined;
  conversationId: string;
  /** `interrupt` joins the running Turn at its next step. Default `defer`. */
  delivery?: InboundMessageDelivery | undefined;
  message: string;
  /** Checked uploads of this Message. */
  uploads?: VerifiedAttachmentUpload[] | undefined;
  idempotencyKey: string;
  /** Inbox item change that this Message reports. */
  reviewItemChange?: InboxItemChangeRecord | undefined;
  /** Applied only when this call creates the conversation root. */
  rootTitle?: string;
  /** Applied only when this call creates the conversation root. */
  rootVisibility?: ConversationPrivacy;
  /** Applied only when this call creates the Conversation, as its parent. */
  spaceRootConversationId?: string;
}

/** Accepted web Message, including an earlier matching request. */
export interface WebMessageAccepted {
  conversationId: string;
  messageId: string;
  status: "accepted" | "duplicate";
}

/** Result when a request can also find an active Turn. */
export type WebMessageResult =
  | WebMessageAccepted
  | { conversationId: string; messageId: string; status: "active" };

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function stableHex(...parts: string[]): string {
  return createHash("sha256")
    .update(parts.join("\u0000"))
    .digest("hex")
    .slice(0, 24);
}

/**
 * Build a durable Conversation id for one web Actor and create key.
 *
 * Retries with the same key must address the same Conversation before the
 * mailbox Message id is derived.
 */
export function createConversationId(args: {
  actorEmail: string;
  idempotencyKey: string;
}): string {
  return `local:web:${stableHex(
    normalizeEmail(args.actorEmail),
    args.idempotencyKey,
  )}`;
}

/** Return the stable Turn id for one mailbox Message. */
export function conversationTurnIdForMessage(messageId: string): string {
  return buildDeterministicTurnId(messageId);
}

/**
 * Store the dashboard participant in the current Conversation actor field.
 *
 * TODO(dcramer): Remove this StoredSlackActor conversion after Conversation
 * actor storage accepts web Actors directly.
 */
function storedActorFromWeb(actor: WebActor): StoredSlackActor {
  return {
    ...(actor.email ? { email: normalizeEmail(actor.email) } : undefined),
    ...(actor.fullName ? { fullName: actor.fullName } : undefined),
  };
}

/**
 * Return whether a person can add a web Message to an existing
 * Conversation: a dashboard Conversation, a Slack thread, or a Thread.
 */
export function acceptsWebMessages(
  conversation: Pick<
    Conversation,
    "conversationId" | "destination" | "kind" | "parentConversationId"
  >,
): boolean {
  if (!isTopLevel(conversation)) return isThread(conversation);
  const { conversationId, destination } = conversation;
  if (destination?.platform === "slack") return true;
  return (
    destination?.platform === "local" && conversationId.startsWith("local:web:")
  );
}

/**
 * Build the web Actor for one signed-in User. Junior is the web provider,
 * so the provider-scoped Actor id is the User id.
 */
export function webActorFromUser(
  user: Pick<User, "displayName" | "email" | "id">,
  profile?: { userName?: string | undefined },
): WebActor {
  return {
    platform: "web",
    userId: user.id,
    email: normalizeEmail(user.email),
    ...(user.displayName ? { fullName: user.displayName } : undefined),
    ...(profile?.userName ? { userName: profile.userName } : undefined),
  };
}

/** Build one web mailbox entry. */
export function buildWebInboundMessage(args: {
  actor: WebActor;
  artifactComments?: ArtifactComments | undefined;
  /** Identity of the web Actor, resolved at ingress. */
  authorIdentityId?: string | undefined;
  conversationId: string;
  createdAtMs?: number;
  delivery?: InboundMessageDelivery | undefined;
  /** Existing Conversation Destination. A child's work keeps none. */
  destination?: Destination | undefined;
  message: string;
  attachments?: MessageAttachment[];
  messageId: string;
  nowMs?: number;
  reviewItemChange?: InboxItemChangeRecord;
}): InboundMessage {
  const text = args.message.trim();
  if (!text && !args.attachments?.length && !args.artifactComments) {
    throw new Error("Web Message must not be empty");
  }
  if (!args.actor.email) {
    throw new Error("Web Actor requires a verified email");
  }
  const nowMs = args.nowMs ?? Date.now();
  // The Turn continues the trace of the request that sent this Message.
  const traceContext = getActiveTraceContext();
  return {
    conversationId: args.conversationId,
    createdAtMs: args.createdAtMs ?? nowMs,
    delivery: args.delivery ?? "defer",
    // TODO(dcramer): Remove InboundMessage.destination after workers read the
    // Conversation Location and no mailbox reader requires Destination.
    ...(args.destination ? { destination: args.destination } : undefined),
    inboundMessageId: args.messageId,
    input: {
      authorId: args.actor.userId,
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
      metadata: {
        authorEmail: normalizeEmail(args.actor.email),
        ...(args.actor.fullName && { authorFullName: args.actor.fullName }),
        authorUserId: args.actor.userId,
        ...(args.actor.userName && { authorUserName: args.actor.userName }),
        // TODO(dcramer): Remove api_turn after deployed mailbox readers use
        // Inbound message Source.kind to identify web input.
        kind: "api_turn",
        messageId: args.messageId,
      } satisfies LegacyWebMailboxMetadata,
    },
    receivedAtMs: nowMs,
    // TODO(dcramer): Replace this string after deployed mailbox readers and
    // writers use a complete web Source.
    source: "web",
    ...(traceContext ? { traceContext } : undefined),
  };
}

/**
 * Record web activity and create a Conversation root when needed. Returns the
 * Destination for the Message's work. A child's work keeps none, so its
 * workers read the Conversation.
 */
export async function recordWebConversationActivity(
  app: Pick<AppContext, "stores">,
  args: {
    actor: WebActor;
    conversationId: string;
    conversationStore?: ConversationStore | undefined;
    /** The Conversation as the caller just read it, so it is not read again. */
    existing?: Conversation | undefined;
    nowMs: number;
    /** Applied only when this call creates the Conversation root. */
    rootTitle?: string;
    /** Applied only when this call creates the Conversation root. */
    rootVisibility?: ConversationPrivacy;
    /** Applied only when this call creates the Conversation root. */
    rootKind?: TopLevelConversationKind;
    /**
     * Applied only when this call creates the Conversation: it starts as a
     * child of this Space root, in its Space, with its Location.
     */
    spaceRootConversationId?: string;
  },
): Promise<Destination | undefined> {
  const store = args.conversationStore ?? app.stores.conversations;
  let existing =
    args.existing ?? (await store.get({ conversationId: args.conversationId }));
  if (!existing && args.spaceRootConversationId) {
    await store.createChild({
      childConversationId: args.conversationId,
      kind: "thread",
      nowMs: args.nowMs,
      parentConversationId: args.spaceRootConversationId,
      source: "web",
      ...(args.rootTitle ? { title: args.rootTitle } : undefined),
    });
    existing = await store.get({ conversationId: args.conversationId });
  }
  const destination = resolveConversationDestination({
    conversationId: args.conversationId,
    existing: existing?.destination,
  });
  const isNewRoot = !existing;
  const visibility = args.rootVisibility === "private" ? "private" : "public";
  const source = isNewRoot
    ? createWebSource(args.conversationId, visibility)
    : undefined;
  await store.recordActivity({
    conversationId: args.conversationId,
    // TODO(dcramer): Remove the Conversation destination write after all
    // readers use its stored Location. A stored Destination is not resent:
    // Continue in Slack may replace it after the read above.
    ...(existing?.destination ? undefined : { destination }),
    nowMs: args.nowMs,
    actor: storedActorFromWeb(args.actor),
    // A dashboard continuation does not replace the root Source.
    // TODO(dcramer): Remove the Conversation source and sessionSource writes
    // after every Turn stores Source and all resume readers use that Turn fact.
    ...(isNewRoot ? { source: "web" as const } : undefined),
    ...(source ? { sessionSource: source } : undefined),
    ...(isNewRoot && args.rootTitle ? { title: args.rootTitle } : undefined),
    ...(isNewRoot ? { visibility } : undefined),
    ...(isNewRoot && args.rootKind ? { kind: args.rootKind } : undefined),
  });
  return existing && !isTopLevel(existing) ? undefined : destination;
}

/** Create a Conversation from web input and enqueue its first Message. */
export async function createAndEnqueueConversation(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  input: CreateConversationInput,
  options: EnqueueOptions,
): Promise<WebMessageAccepted> {
  if (!input.actor.email) {
    throw new Error("Web Actor requires a verified email");
  }
  const conversationId = createConversationId({
    actorEmail: input.actor.email,
    idempotencyKey: input.idempotencyKey,
  });
  return await appendAndEnqueueWebMessage(
    app,
    {
      actor: input.actor,
      conversationId,
      idempotencyKey: input.idempotencyKey,
      message: input.message,
      artifactComments: input.artifactComments,
      uploads: input.uploads,
      ...(input.title ? { rootTitle: input.title } : undefined),
      rootVisibility: input.visibility === "private" ? "private" : "public",
      ...(input.spaceRootConversationId
        ? { spaceRootConversationId: input.spaceRootConversationId }
        : undefined),
    },
    options,
  );
}

/** Append one web Message and optionally require an idle Conversation. */
export function appendAndEnqueueWebMessage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  input: AppendWebMessageInput,
  options: EnqueueOptions & { exclusive: true },
): Promise<WebMessageResult>;
export function appendAndEnqueueWebMessage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  input: AppendWebMessageInput,
  options: EnqueueOptions,
): Promise<WebMessageAccepted>;
export async function appendAndEnqueueWebMessage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  input: AppendWebMessageInput,
  options: EnqueueOptions & { exclusive?: boolean },
): Promise<WebMessageResult> {
  const text = input.message.trim();
  if (!text && !input.uploads?.length && !input.artifactComments) {
    throw new Error("Web Message must not be empty");
  }
  if (!input.actor.email) {
    throw new Error("Web Actor requires a verified email");
  }
  const nowMs = options.nowMs ?? Date.now();
  const messageId = await webMessageId({
    conversationId: input.conversationId,
    idempotencyKey: input.idempotencyKey,
  });
  const destination = await recordWebConversationActivity(app, {
    actor: input.actor,
    conversationId: input.conversationId,
    conversationStore: options.conversationStore,
    existing: input.conversation,
    nowMs,
    ...(input.rootTitle && { rootTitle: input.rootTitle }),
    ...(input.rootVisibility && { rootVisibility: input.rootVisibility }),
    ...(input.spaceRootConversationId && {
      spaceRootConversationId: input.spaceRootConversationId,
    }),
  });
  let attachments: MessageAttachment[] = [];
  if (input.uploads?.length) {
    if (!options.attachmentStorage)
      throw new Error("Attachment storage is unavailable.");
    // The Conversation row exists now, so attachment rows can refer to it.
    attachments = await recordAttachmentUploads({
      conversationId: input.conversationId,
      db: app.sql,
      nowMs,
      storage: options.attachmentStorage,
      uploads: input.uploads,
    });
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
        conversationId: input.conversationId,
        delivery: input.delivery,
        destination,
        message: text,
        attachments,
        artifactComments: input.artifactComments,
        messageId,
        nowMs,
        ...(input.reviewItemChange && {
          reviewItemChange: input.reviewItemChange,
        }),
      }),
      conversationStore: options.conversationStore,
      nowMs,
      queue: options.queue,
      state: options.state ?? app.state,
    });
  let result: Awaited<ReturnType<typeof enqueueTo>>;
  try {
    result = await enqueueTo(destination);
  } catch (error) {
    // Continue in Slack moves only a root.
    if (!destination) throw error;
    // Continue in Slack can move an idle Conversation between the read
    // above and the mailbox lock. The Message follows the move.
    const stored = await (
      options.conversationStore ?? app.stores.conversations
    ).get({ conversationId: input.conversationId });
    const current = resolveConversationDestination({
      conversationId: input.conversationId,
      existing: stored?.destination,
    });
    if (sameDestination(current, destination)) throw error;
    result = await enqueueTo(current);
  }
  const status = result.status === "appended" ? "accepted" : result.status;
  return {
    conversationId: input.conversationId,
    messageId,
    status,
  };
}
