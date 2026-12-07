// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Core writes only agent history, but the dashboard,
// status, ACP and the eval fixture read the visible messages and Turn
// lifecycle events. This writes them when a core Turn reads inputs, with main's
// shapes and idempotency keys.
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { compat__recordCoreProgress } from "@/conversations/sql/compat__core-work";
import { nextDetailVersion } from "@/conversations/sql/detail-version";
import { juniorConversations } from "@/db/schema";
import { createSqlConversationEventStore } from "@/conversations/sql/history";
import { projectConversationMessages } from "@/conversations/message-projection";
import { turnStartedKey } from "@/conversations/turn-keys";
import { NON_TEXT_MESSAGE_TEXT } from "@/chat/runtime/conversation-message";
import {
  latestConversationMessageSeq,
  normalizeConversationText,
} from "@/chat/services/conversation-memory";
import type { EngineContext } from "@/core/engine-context";
import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  parentMessageAuthor,
  parentTaskText,
} from "@/chat/child-agents/parent-message";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { parentMessageSender } from "@/conversations/kind-behavior";
import { turnInputPayloadSchema, type TurnInputPayload } from "./input-payload";
import { inputSource } from "./input-source";
import { compat__personMessageId } from "./compat__message-id";
import { readsFirstTurnInputs } from "./requester";
import type { HostEngineContext } from "./engine-context";

/**
 * Compat: writes the person's visible `message` event for each input that a
 * step reads. Idempotency keys make a second run write nothing.
 */
export async function compat__writeInputMessages(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: ClaimedTurn,
  inputs: UnreadInput[],
): Promise<void> {
  // As main's `webTurnInputMessages`, a Turn saves its first web input
  // unreplied. `message_handled` records the reply.
  const first = await readsFirstTurnInputs({ executor }, turn, inputs);
  await executor.transaction(() =>
    createSqlConversationEventStore(executor, state).append(
      turn.conversationId,
      inputs.map((input, index) =>
        compat__inputMessageEvent(input, first && index === 0),
      ),
    ),
  );
}

/**
 * Compat: at the step that reads the Turn's first inputs, writes its
 * `turn_started` event with them. Its idempotency key makes a second run
 * write nothing.
 */
export async function compat__writeTurnStarted(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: ClaimedTurn,
  inputs: UnreadInput[],
): Promise<void> {
  if (!(await readsFirstTurnInputs({ executor }, turn, inputs))) {
    return;
  }
  const started = {
    idempotencyKey: turnStartedKey(turn.turnId),
    createdAtMs: Date.now(),
    data: {
      type: "turn_started" as const,
      turnId: turn.turnId,
      inputMessageIds: inputs.map(compat__personMessageId),
      surface: await turnSurface({ executor }, turn.turnId),
      ...(await threadContextCursor(
        { executor, state },
        turn.conversationId,
        inputs,
      )),
    },
  };
  await executor.transaction(async () => {
    await createSqlConversationEventStore(executor, state).append(
      turn.conversationId,
      [started],
    );
    await compat__recordCoreProgress(
      executor.db(),
      turn.conversationId,
      started.createdAtMs,
    );
    await compat__setChildActor({ executor }, turn.conversationId, inputs[0]);
  });
}

// As main's first Turn of a child agent, the child's Actor is the Identity
// that its first Turn runs as, such as the root's person. Set once.
async function compat__setChildActor(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  input: Pick<UnreadInput, "actorIdentityId"> | undefined,
): Promise<void> {
  if (!input?.actorIdentityId) {
    return;
  }
  await executor
    .db()
    .update(juniorConversations)
    .set({
      actorIdentityId: input.actorIdentityId,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        eq(juniorConversations.conversationId, conversationId),
        isNotNull(juniorConversations.parentConversationId),
        isNull(juniorConversations.actorIdentityId),
      ),
    );
}

// Main saves a Message's text with normalized line ends, and a Slack
// message with no text as `toConversationMessage`'s placeholder.
function compat__visibleText(payload: TurnInputPayload): string {
  const text = normalizeConversationText(payload.text);
  return text || (payload.slackChannel ? NON_TEXT_MESSAGE_TEXT : text);
}

/** Compat: main's visible `message` event of one input. */
export function compat__inputMessageEvent(
  input: Pick<
    UnreadInput,
    "actorIdentityId" | "inputId" | "payload" | "sentAt" | "source"
  >,
  firstOfTurn: boolean,
) {
  const messageId = compat__personMessageId(input);
  const payload = turnInputPayloadSchema.parse(input.payload);
  const sender = parentMessageSender(inputSource(input.source));
  const authorIdentityId =
    payload.compat__messageAuthorIdentityId ?? input.actorIdentityId;
  const meta = payload.compat__messageMeta && {
    ...payload.compat__messageMeta,
    ...(firstOfTurn && payload.actor.platform === "web"
      ? { replied: false }
      : undefined),
  };
  return {
    idempotencyKey: `message:${messageId}`,
    createdAtMs: input.sentAt.getTime(),
    data: {
      type: "message" as const,
      messageId,
      role: "user" as const,
      text: sender
        ? compat__parentMessageText(payload)
        : compat__visibleText(payload),
      // As main's `toConversationMessage`, a bot's message names no author
      // until it gets its own bot Identity (getsentry/junior#2439).
      // Guardian and activity reads count a message with one as a person's.
      ...(sender
        ? compat__parentMessageFields(payload, sender, firstOfTurn)
        : {
            ...(meta ? { meta } : undefined),
            ...(payload.authorIsBot || !authorIdentityId
              ? undefined
              : { authorIdentityId }),
          }),
    },
  };
}

// As main's parent batch Message, the child model's input with the parent's
// own words as its request text.
function compat__parentMessageText(payload: TurnInputPayload): string {
  return normalizeConversationText(
    parentTaskText({
      agentType: payload.parentMessage?.agentType,
      fork: payload.parentMessage?.fork,
      text: payload.text,
    }),
  );
}

// Main's parent batch Message names main's parent agent author and the
// system Identity, and is a mention that the Turn saves unreplied.
function compat__parentMessageFields(
  payload: TurnInputPayload,
  sender: string,
  firstOfTurn: boolean,
) {
  const requestText = payload.text.trim();
  return {
    authorIdentityId: SYSTEM_IDENTITY_ID,
    meta: {
      author: parentMessageAuthor(sender),
      explicitMention: true,
      ...(firstOfTurn ? { replied: false } : undefined),
      ...(requestText ? { requestText } : undefined),
    },
  };
}

// Main's cursor of the Messages that a Turn's thread context covers: the
// highest Message seq when the Turn starts. Main saves a Slack input's
// Message at intake, before that, and any other input's in the Turn, after.
async function threadContextCursor(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  conversationId: string,
  inputs: UnreadInput[],
): Promise<{ threadContextThroughSeq?: number }> {
  const later = new Set(
    inputs
      .filter((input) => inputSource(input.source).kind !== "slack")
      .map(compat__personMessageId),
  );
  const history = await createSqlConversationEventStore(
    executor,
    state,
  ).loadMessageHistory(conversationId);
  const seq = latestConversationMessageSeq({
    messages: projectConversationMessages(history).filter(
      (message) => !later.has(message.id),
    ),
  });
  return seq === undefined ? {} : { threadContextThroughSeq: seq };
}

// Main's surfaces name the product, not the platform. A core Turn that
// answers in Slack is a Slack Turn; any other is an API Turn.
async function turnSurface(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<"slack" | "api"> {
  const destination = await findTurnDestination({ executor }, turnId);
  return destination?.["platform"] === "slack" ? "slack" : "api";
}
