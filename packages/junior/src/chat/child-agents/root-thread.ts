import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
import * as z from "zod";
import type { Actor } from "@/chat/actor";
import type { ThreadEvent } from "@/threads/history";
import { sameActorIdentity } from "@/chat/provenance";
import type { Thread } from "@/threads/store";
import { LINE_BREAK } from "@sentry/junior-plugin-api";
import type { RootThread, RootThreadMessage } from "@/chat/guardian/proposal";
import { readParentAgentTask } from "@/chat/input-tags";
import { readActorIdentity } from "@/chat/identities/viewer";
import { isParentMessageAuthor } from "@/threads/parent-message-author";

const MAX_ROOT_MESSAGES = 16;
const MAX_ROOT_MESSAGE_CHARS = 4_000;
const MAX_ROOT_THREAD_CHARS = 24_000;
const MAX_ROOT_MESSAGE_EVENTS = 64;

type MessageData = Extract<
  ThreadEvent["data"],
  { type: "message" | "message_updated" }
>;

const messageAuthorSchema = z.object({
  isBot: z.unknown().optional(),
  userId: z.string(),
});

function messageAuthor(root: Thread, data: MessageData): Actor | undefined {
  const author = messageAuthorSchema.safeParse(data.meta?.["author"]).data;
  const userId = author?.userId.trim();
  if (!userId || author?.isBot === true) {
    return undefined;
  }
  const session = root.sessionSource;
  const platform = session?.kind ?? root.destination?.platform;
  if (platform === "slack") {
    const teamId =
      session?.kind === "slack"
        ? session.teamId
        : root.destination?.platform === "slack"
          ? root.destination.teamId
          : undefined;
    return teamId ? { platform, teamId, userId } : undefined;
  }
  return platform === "local" || platform === "web"
    ? { platform, userId }
    : undefined;
}

async function actorIdentityIds(
  app: Pick<BaseContext, "sql" | "state">,
  actor: Actor,
): Promise<Set<string>> {
  const resolved = await readActorIdentity(app, actor);
  const identities =
    resolved?.user?.identities ?? (resolved ? [resolved.identity] : []);
  return new Set(identities.map((identity) => identity.id));
}

function eventRequest(data: MessageData): string | undefined {
  const { eventType, requestText } = data.meta ?? {};
  return eventType !== undefined && typeof requestText === "string"
    ? requestText
    : undefined;
}

function messageLabel(
  root: Thread,
  data: MessageData,
  actor: Actor | undefined,
  personIdentityIds: ReadonlySet<string>,
): RootThreadMessage["author"] {
  if (data.role === "assistant") {
    return "assistant";
  }
  if (data.role !== "user") {
    return "system";
  }
  const stored = messageAuthorSchema.safeParse(data.meta?.["author"]).data;
  if (isParentMessageAuthor(stored)) {
    return "user";
  }
  if (data.meta?.["eventType"] !== undefined) {
    return eventRequest(data) === undefined ? "event" : "other person";
  }
  if (stored?.isBot === true) {
    return "agent";
  }
  if (data.authorIdentityId && personIdentityIds.has(data.authorIdentityId)) {
    return "user";
  }
  const author = messageAuthor(root, data);
  if (
    author?.platform === "local" &&
    actor &&
    sameActorIdentity(author, actor)
  ) {
    return "user";
  }
  if (data.meta?.["trustedAuthor"] !== true) {
    return "untrusted person";
  }
  return "other person";
}

function renderedChars(message: RootThreadMessage): number {
  const lines = message.text.split("\n").length;
  return message.text.length + lines * (message.author.length + 2);
}

function canAuthorize(message: RootThreadMessage): boolean {
  return message.author === "user" || message.author === "other person";
}

function messageText(data: MessageData): string {
  const text = eventRequest(data) ?? data.text;
  const lines = text.split(LINE_BREAK).join("\n").trim();
  return readParentAgentTask(lines) ?? lines;
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const half = Math.floor((maxChars - 40) / 2);
  return `${text.slice(0, half)}\n[truncated ${text.length - 2 * half} characters]\n${text.slice(-half)}`;
}

async function readOpeningMessage(
  app: Pick<ThreadsContext, "stores">,
  root: Thread,
  page: ReadonlyMap<string, MessageData>,
): Promise<{ data: MessageData; seq?: number } | undefined> {
  const store = app.stores.events;
  const event = (
    await store.query(root.threadId, {
      afterSeq: -1,
      limit: 1,
      types: ["message"],
    })
  ).events[0];
  if (event?.data.type !== "message") {
    return undefined;
  }
  const inPage = page.get(event.data.messageId);
  return inPage ? { data: inPage } : { data: event.data, seq: event.seq };
}

export async function readRootThread(
  app: Pick<BaseContext, "sql" | "state"> & Pick<ThreadsContext, "stores">,
  args: {
    actor: Actor | undefined;
    threadId: string;
  },
): Promise<RootThread> {
  const root = await app.stores.threads.get({
    threadId: args.threadId,
  });
  if (!root) {
    return { messages: [], truncated: false };
  }
  const page = await app.stores.events.query(root.threadId, {
    limit: MAX_ROOT_MESSAGE_EVENTS,
    types: ["message", "message_updated"],
  });
  const byId = new Map<string, MessageData>();
  const orphanEdits = new Map<string, string>();
  for (const event of page.events) {
    const data = event.data as MessageData;
    if (data.type === "message") {
      byId.set(data.messageId, data);
      continue;
    }
    const original = byId.get(data.messageId);
    if (original) {
      byId.set(data.messageId, { ...original, text: data.text });
    } else {
      orphanEdits.set(data.messageId, data.text);
    }
  }
  const pinnedRead = await readOpeningMessage(app, root, byId);
  const openingEdit = pinnedRead
    ? orphanEdits.get(pinnedRead.data.messageId)
    : undefined;
  if (pinnedRead) {
    orphanEdits.delete(pinnedRead.data.messageId);
  }
  const opening =
    pinnedRead && openingEdit !== undefined
      ? { ...pinnedRead.data, text: openingEdit }
      : pinnedRead?.data;
  const personIdentityIds = args.actor
    ? await actorIdentityIds(app, args.actor)
    : new Set<string>();
  const all: Array<RootThreadMessage & { messageId: string }> = [];
  for (const data of byId.values()) {
    const text = messageText(data);
    if (!text || data.messageId === opening?.messageId) {
      continue;
    }
    all.push({
      author: messageLabel(root, data, args.actor, personIdentityIds),
      messageId: data.messageId,
      text: truncate(text, MAX_ROOT_MESSAGE_CHARS),
    });
  }
  const openingText = opening ? messageText(opening) : "";
  const pinned: RootThreadMessage[] =
    opening && openingText
      ? [
          {
            author: messageLabel(root, opening, args.actor, personIdentityIds),
            text: truncate(openingText, MAX_ROOT_MESSAGE_CHARS),
          },
        ]
      : [];
  const kept = new Set<number>();
  let chars = pinned[0] ? renderedChars(pinned[0]) : 0;
  for (let index = all.length - 1; index >= 0; index -= 1) {
    const message = all[index]!;
    if (!canAuthorize(message)) {
      continue;
    }
    if (chars + renderedChars(message) > MAX_ROOT_THREAD_CHARS) {
      break;
    }
    kept.add(index);
    chars += renderedChars(message);
  }
  let contextMessages = 0;
  for (let index = all.length - 1; index >= 0; index -= 1) {
    const message = all[index]!;
    if (canAuthorize(message) || contextMessages >= MAX_ROOT_MESSAGES) {
      continue;
    }
    if (chars + renderedChars(message) > MAX_ROOT_THREAD_CHARS) {
      continue;
    }
    kept.add(index);
    chars += renderedChars(message);
    contextMessages += 1;
  }
  const messages: RootThreadMessage[] = [];
  let omitted = 0;
  const addGapNote = () => {
    if (omitted > 0) {
      messages.push({
        author: "system",
        text: `[${omitted} ${omitted === 1 ? "message is" : "messages are"} not shown here. A reply after this note may answer one of them.]`,
      });
      omitted = 0;
    }
  };
  for (const [index, message] of all.entries()) {
    if (!kept.has(index)) {
      omitted += 1;
      continue;
    }
    addGapNote();
    messages.push({ author: message.author, text: message.text });
  }
  addGapNote();
  const firstSeq = page.events[0]?.seq;
  const hasOlder =
    pinnedRead?.seq === undefined || firstSeq === undefined
      ? page.hasOlder
      : (
          await app.stores.events.query(root.threadId, {
            afterSeq: pinnedRead.seq,
            beforeSeq: firstSeq,
            limit: 1,
            types: ["message", "message_updated"],
          })
        ).events.length > 0;
  return {
    messages: [...pinned, ...messages],
    truncated: hasOlder || orphanEdits.size > 0 || kept.size < all.length,
  };
}
