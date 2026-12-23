import { objectTypeSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { messageAttachmentSchema } from "@/chat/attachments/input";
import { artifactCommentsSchema } from "@/threads/artifact-comments";
import { inboxItemChangeRecordSchema } from "@/threads/inbox-item-change";
import { messageCardRefSchema } from "@/threads/cards";

const authorFields = {
  email: z.string().optional(),
  fullName: z.string().optional(),
  isBot: z.boolean().optional(),
  userId: z.string().optional(),
  userName: z.string().optional(),
};

const threadAuthorSchema = z.object(authorFields).strict();

export type ThreadAuthor = z.output<typeof threadAuthorSchema>;

const threadMessageEventSchema = z
  .object({
    eventType: z.string(),
    label: z.string().optional(),
    objectType: objectTypeSchema.optional(),
    trustedSummary: z.string().optional(),
  })
  .strict();

export type ThreadMessageEvent = z.output<typeof threadMessageEventSchema>;

const metaFields = {
  author: threadAuthorSchema,
  objectCards: z.array(messageCardRefSchema),
  attachments: z.array(messageAttachmentSchema),
  slackFileIds: z.array(z.string()),
  artifactComments: artifactCommentsSchema,
  source: z.enum(["slack", "web"]),
  eventType: z.string(),
  eventNamespace: z.string(),
  eventIdentifier: z.string(),
  eventObjectType: objectTypeSchema,
  eventStatus: z.string(),
  eventWatchId: z.string(),
  heldInput: z.literal(true),
  senderIdentityId: z.string(),
  events: z.array(threadMessageEventSchema),
  explicitMention: z.union([z.boolean(), z.literal("false")]),
  trustedSummary: z.string(),
  imageFileIds: z.array(z.string()),
  replied: z.boolean(),
  reviewItemChanges: z.array(inboxItemChangeRecordSchema),
  slackTs: z.string(),
  skippedReason: z.string(),
  trustedAuthor: z.literal(true),
  cards: z.array(z.unknown()),
  quiet: z.literal(true),
  progress: z.literal(true),
  agentInvocationId: z.string(),
  requestText: z.string(),
};

export const storedMessageMetaSchema = z.object(metaFields).strict().partial();

export type StoredMessageMeta = z.output<typeof storedMessageMetaSchema>;

export type ThreadMessageMeta = Omit<StoredMessageMeta, "author">;

function readKnownFields(
  readers: Readonly<Record<string, z.ZodType>>,
  value: unknown,
): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (!Object.hasOwn(readers, key)) return [];
      const parsed = readers[key]!.safeParse(item);
      return parsed.success ? [[key, parsed.data]] : [];
    }),
  );
}

const storedFieldReaders: Record<string, z.ZodType> = {
  ...metaFields,
  author: z.preprocess(
    (value) => readKnownFields(authorFields, value),
    threadAuthorSchema,
  ),
  objectCards: z.array(messageCardRefSchema.strip()),
};

export const storedMessageMetaReadSchema = z.preprocess(
  (value) => readKnownFields(storedFieldReaders, value),
  storedMessageMetaSchema.optional(),
);

export function legacyImageFileIds(meta: StoredMessageMeta | undefined) {
  return meta?.imageFileIds;
}

export function legacyMessageCards(meta: StoredMessageMeta | undefined) {
  return meta?.cards;
}

export function legacyParentAgentInvocationId(
  meta: StoredMessageMeta | undefined,
): string | undefined {
  return meta?.agentInvocationId;
}

export function legacyQuietReply(meta: StoredMessageMeta | undefined): boolean {
  return meta?.quiet === true;
}
