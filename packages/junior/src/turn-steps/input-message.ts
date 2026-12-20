import type { StateAdapter } from "chat";
import * as z from "zod";
import { NON_TEXT_MESSAGE_TEXT } from "@/chat/runtime/thread-message";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import {
  parentMessageAuthor,
  parentTaskText,
} from "@/chat/child-agents/parent-message";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import {
  defaultInputMessageId,
  inputIdOfMessageId,
  inputMessageKey,
  inputMessageMeta,
  readInputMessage,
  type InputMessage,
} from "@/core/turn/input-messages";
import type { UnreadInput } from "@/core/turn/inbox";
import type { JuniorSqlDatabase } from "@/db/db";
import type { TurnSource } from "@/db/schema/turn-inbox";
import { parentMessageSender } from "@/threads/kind-behavior";
import { resolveEventActorIdentityId } from "@/threads/sql/event-actor";
import { isWebMessageId } from "@/threads/web-message-id";
import { inputSource } from "./input-source";
import type { TurnInputPayload } from "./input-payload";
import { turnInputPayloadSchema } from "./input-payload";

export type VisibleMessage = Pick<InputMessage, "authorIdentityId" | "meta">;

type MessageFacts = Pick<
  TurnInputPayload,
  "actor" | "parentMessage" | "slackChannel" | "text"
>;

function messageText(facts: MessageFacts, sender: string | undefined): string {
  if (sender) {
    return normalizeThreadText(
      parentTaskText({
        agentType: facts.parentMessage?.agentType,
        fork: facts.parentMessage?.fork,
        text: facts.text,
      }),
    );
  }
  const text = normalizeThreadText(facts.text);
  return text || (facts.slackChannel ? NON_TEXT_MESSAGE_TEXT : text);
}

export function inputMessageOf(args: {
  messageId?: string | undefined;
  facts: MessageFacts;
  source: TurnSource;
  visible: VisibleMessage;
}): InputMessage {
  const sender = parentMessageSender(inputSource(args.source));
  return {
    ...(args.messageId ? { messageId: args.messageId } : undefined),
    text: messageText(args.facts, sender),
    ...(args.visible.authorIdentityId
      ? { authorIdentityId: args.visible.authorIdentityId }
      : undefined),
    ...(args.visible.meta ? { meta: args.visible.meta } : undefined),
    ...(sender || args.facts.actor.platform === "web"
      ? { awaitsReply: true }
      : undefined),
  };
}

export async function withMessageAuthor(
  app: { state: StateAdapter },
  executor: JuniorSqlDatabase,
  args: { threadId: string; message: InputMessage; nowMs: number },
): Promise<InputMessage> {
  const { message } = args;
  if (message.authorIdentityId) return message;
  const authorIdentityId = await resolveEventActorIdentityId(app, executor, {
    threadId: args.threadId,
    data: {
      type: "message",
      messageId: message.messageId ?? "",
      role: "user",
      text: message.text,
      ...(message.meta ? { meta: message.meta } : undefined),
    },
    nowMs: args.nowMs,
  });
  return authorIdentityId ? { ...message, authorIdentityId } : message;
}

const legacyMessageIdSchema = z.object({
  compat__messageId: z.string().min(1).optional(),
});

export function inputMessageId(input: {
  inputId: string;
  payload: unknown;
}): string {
  return (
    readInputMessage(input.payload)?.messageId ??
    legacyMessageIdSchema.parse(input.payload).compat__messageId ??
    defaultInputMessageId(input.inputId)
  );
}

export function isPersonMessageId(messageId: string): boolean {
  return (
    inputIdOfMessageId(messageId) !== undefined || isWebMessageId(messageId)
  );
}

export function legacyInputMessage(
  input: Pick<
    UnreadInput,
    "actorIdentityId" | "inputId" | "payload" | "source"
  >,
): InputMessage {
  const payload = turnInputPayloadSchema.parse(input.payload);
  const sender = parentMessageSender(inputSource(input.source));
  return inputMessageOf({
    messageId: inputMessageId(input),
    facts: payload,
    source: input.source,
    visible:
      payload.compat__message ??
      (sender
        ? parentVisibleMessage(sender, payload.text)
        : {
            ...(payload.compat__messageMeta
              ? { meta: payload.compat__messageMeta }
              : undefined),
            ...(payload.authorIsBot || !input.actorIdentityId
              ? undefined
              : { authorIdentityId: input.actorIdentityId }),
          }),
  });
}

export function parentVisibleMessage(
  parentThreadId: string,
  text: string,
): VisibleMessage {
  const requestText = text.trim();
  return {
    authorIdentityId: SYSTEM_IDENTITY_ID,
    meta: {
      author: parentMessageAuthor(parentThreadId),
      explicitMention: true,
      ...(requestText ? { requestText } : undefined),
    },
  };
}

export function inputMessageEvent(
  input: Pick<
    UnreadInput,
    "actorIdentityId" | "inputId" | "payload" | "sentAt" | "source"
  >,
  firstOfTurn: boolean,
) {
  const message = readInputMessage(input.payload) ?? legacyInputMessage(input);
  const messageId = message.messageId ?? defaultInputMessageId(input.inputId);
  const meta = inputMessageMeta(message, firstOfTurn);
  return {
    idempotencyKey: inputMessageKey(messageId),
    createdAtMs: input.sentAt.getTime(),
    data: {
      type: "message" as const,
      messageId,
      role: "user" as const,
      text: message.text,
      ...(meta ? { meta } : undefined),
      ...(message.authorIdentityId
        ? { authorIdentityId: message.authorIdentityId }
        : undefined),
    },
  };
}
