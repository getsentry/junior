// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Core writes only agent history, but the dashboard,
// status, ACP and the eval fixture read the visible messages and Turn
// lifecycle events. This writes them when a core Turn reads inputs, with main's
// shapes and idempotency keys.
import { eq, max } from "drizzle-orm";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { turnStartedKey } from "@/chat/conversations/turn-keys";
import type { EngineContext } from "@/core/engine-context";
import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorConversationEvents } from "@/db/schema";
import { parentMessageAuthor } from "@/chat/child-agents/parent-message";
import { parentMessageSender } from "@/chat/conversations/kind-behavior";
import { turnInputPayloadSchema } from "./input-payload";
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
      inputs.map((input, index) => inputMessage(input, first && index === 0)),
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
      inputMessageIds: inputs.map((input) =>
        compat__personMessageId(input.inputId),
      ),
      surface: await turnSurface({ executor }, turn.turnId),
      ...(await threadContextCursor({ executor }, turn.conversationId)),
    },
  };
  await executor.transaction(() =>
    createSqlConversationEventStore(executor, state).append(
      turn.conversationId,
      [started],
    ),
  );
}

function inputMessage(input: UnreadInput, firstOfTurn: boolean) {
  const messageId = compat__personMessageId(input.inputId);
  const payload = turnInputPayloadSchema.parse(input.payload);
  const sender = parentMessageSender(inputSource(input.source));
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
      text: payload.text,
      // As main's `toConversationMessage`, a bot's message names no author
      // until it gets its own bot Identity (getsentry/junior#2439).
      // Guardian and activity reads count a message with one as a person's.
      // A parent message names main's parent agent author instead.
      ...(sender
        ? { meta: { author: parentMessageAuthor(sender) } }
        : {
            ...(meta ? { meta } : undefined),
            ...(payload.authorIsBot
              ? undefined
              : { authorIdentityId: input.actorIdentityId }),
          }),
    },
  };
}

// Main's cursor of the Messages that a Turn's thread context covers: every
// one stored when the Turn starts, so any event's seq bounds them. This
// Turn's inputs come later, and the thread context leaves out every core
// input by its id.
async function threadContextCursor(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<{ threadContextThroughSeq?: number }> {
  const [row] = await executor
    .db()
    .select({ seq: max(juniorConversationEvents.seq) })
    .from(juniorConversationEvents)
    .where(eq(juniorConversationEvents.conversationId, conversationId));
  return row?.seq == null ? {} : { threadContextThroughSeq: row.seq };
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
