import type { ObjectType } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { MessageAttachment } from "@/chat/attachments/input";
import type { MessageCard, MessageCardRef } from "@/threads/cards";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import type { ArtifactComments } from "@/artifacts/comments";

type ThreadRole = "assistant" | "system" | "user";

export interface ThreadAuthor {
  email?: string | undefined;
  fullName?: string;
  isBot?: boolean | undefined;
  userId?: string;
  userName?: string | undefined;
}

export interface ThreadMessageEvent {
  eventType: string;
  label?: string;
  objectType?: ObjectType;
  trustedSummary?: string;
}

export interface ThreadMessageMeta {
  cards?: MessageCard[];
  objectCards?: MessageCardRef[];
  attachments?: MessageAttachment[];
  slackFileIds?: string[];
  attachmentCount?: number;
  artifactComments?: ArtifactComments;
  source?: "slack" | "web";
  eventType?: string;
  eventNamespace?: string;
  eventIdentifier?: string;
  eventObjectType?: ObjectType | undefined;
  eventStatus?: string;
  eventWatchId?: string;
  senderIdentityId?: string;
  events?: ThreadMessageEvent[];
  explicitMention?: boolean | undefined;
  trustedSummary?: string;
  imageAttachmentCount?: number | undefined;
  imageFileIds?: string[];
  imagesHydrated?: boolean;
  quiet?: true;
  replied?: boolean;
  requestText?: string;
  reviewItemChanges?: InboxItemChangeRecord[];
  slackTs?: string;
  skippedReason?: string | undefined;
  trustedAuthor?: true;
}

export interface ThreadMessage {
  author?: ThreadAuthor;
  authorIdentityId?: string;
  createdAtMs: number;
  id: string;
  meta?: ThreadMessageMeta;
  role: ThreadRole;
  seq?: number;
  text: string;
}

export interface ThreadProcessingState {
  activeTurnId?: string | undefined;
  lastCompletedAtMs?: number | undefined;
  pendingAuth?: ThreadPendingAuthState | undefined;
}

interface ThreadPendingAuthBase {
  linkSentAtMs: number;
  provider: string;
  actorId: string;
  scope?: string;
  sessionId: string;
}

export type ThreadPendingAuthState =
  | (ThreadPendingAuthBase & {
      authSessionId: string;
      kind: "mcp";
    })
  | (ThreadPendingAuthBase & {
      kind: "plugin";
    });

export interface ThreadVisionSummary {
  analyzedAtMs: number;
  summary: string;
}

export interface ThreadVisionState {
  backfillCompletedAtMs?: number | undefined;
  byFileId: Record<string, ThreadVisionSummary>;
}

export interface ThreadState {
  historyFromSeq?: number | undefined;
  messages: ThreadMessage[];
  processing: ThreadProcessingState;
  schemaVersion: 1;
  vision: ThreadVisionState;
}

function defaultThreadState(): ThreadState {
  return {
    schemaVersion: 1,
    messages: [],
    processing: {},
    vision: {
      byFileId: {},
    },
  };
}

const nonEmptyString = z.string().refine((value) => value.trim().length > 0);
const optionalString = nonEmptyString.optional().catch(undefined);
const optionalNumber = z.number().optional().catch(undefined);

const pendingAuthCommonFields = {
  provider: nonEmptyString,
  actorId: nonEmptyString,
  sessionId: nonEmptyString,
  linkSentAtMs: z.number(),
  scope: optionalString,
};

const pendingAuthSchema = z.discriminatedUnion("kind", [
  z.object({
    ...pendingAuthCommonFields,
    kind: z.literal("mcp"),
    authSessionId: nonEmptyString,
  }),
  z.object({ ...pendingAuthCommonFields, kind: z.literal("plugin") }),
]);

const visionSummarySchema = z.object({
  summary: nonEmptyString,
  analyzedAtMs: z.number().refine((value) => value !== 0),
});

const storedThreadStateSchema = z.object({
  conversation: z
    .object({
      processing: z
        .object({
          activeTurnId: optionalString,
          lastCompletedAtMs: optionalNumber,
          pendingAuth: pendingAuthSchema.optional().catch(undefined),
        })
        .catch(() => ({})),
      vision: z
        .object({
          backfillCompletedAtMs: optionalNumber,
          byFileId: z.record(z.string(), z.unknown()).catch(() => ({})),
        })
        .catch(() => ({ byFileId: {} })),
    })
    .catch(() => ({ processing: {}, vision: { byFileId: {} } })),
});

export function coerceThreadState(value: unknown): ThreadState {
  const parsed = storedThreadStateSchema.safeParse(value);
  if (!parsed.success) {
    return defaultThreadState();
  }

  const { processing, vision } = parsed.data.conversation;
  const byFileId: Record<string, ThreadVisionSummary> = {};
  for (const [fileId, entry] of Object.entries(vision.byFileId)) {
    if (fileId.trim().length === 0) continue;
    const summary = visionSummarySchema.safeParse(entry);
    if (!summary.success) continue;
    byFileId[fileId] = summary.data;
  }

  return {
    schemaVersion: 1,
    messages: [],
    processing,
    vision: {
      backfillCompletedAtMs: vision.backfillCompletedAtMs,
      byFileId,
    },
  };
}

export function buildThreadStatePatch(conversation: ThreadState): {
  conversation: Pick<ThreadState, "schemaVersion" | "processing">;
} {
  return {
    conversation: {
      schemaVersion: 1,
      processing: { ...conversation.processing },
    },
  };
}
