import { createSqlThreadEventStore } from "@/threads/sql/history";
import { NON_TEXT_MESSAGE_TEXT } from "@/chat/runtime/thread-message";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import type { UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { parentTaskText } from "@/chat/child-agents/parent-message";
import { parentMessageSender } from "@/threads/kind-behavior";
import { turnInputPayloadSchema, type TurnInputPayload } from "./input-payload";
import { inputSource } from "./input-source";
import { compat__personMessageId } from "./compat__message-id";
import {
  compat__parentMessage,
  type CompatVisibleMessage,
} from "./compat__input-message";
import { readsFirstTurnInputs } from "./requester";
import type { HostEngineContext } from "./engine-context";

export async function compat__writeInputMessages(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: ClaimedTurn,
  inputs: UnreadInput[],
): Promise<void> {
  const first = await readsFirstTurnInputs({ executor }, turn, inputs);
  await executor.transaction(() =>
    createSqlThreadEventStore(executor, state).append(
      turn.threadId,
      inputs.map((input, index) =>
        compat__inputMessageEvent(input, first && index === 0),
      ),
    ),
  );
}

function compat__visibleText(payload: TurnInputPayload): string {
  const text = normalizeThreadText(payload.text);
  return text || (payload.slackChannel ? NON_TEXT_MESSAGE_TEXT : text);
}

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
  const visible =
    payload.compat__message ?? compat__queuedMessage(input, payload, sender);
  const meta = visible.meta && {
    ...visible.meta,
    ...(firstOfTurn && (sender || payload.actor.platform === "web")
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
      ...(meta ? { meta } : undefined),
      ...(visible.authorIdentityId
        ? { authorIdentityId: visible.authorIdentityId }
        : undefined),
    },
  };
}

function compat__queuedMessage(
  input: Pick<UnreadInput, "actorIdentityId">,
  payload: TurnInputPayload,
  sender: string | undefined,
): CompatVisibleMessage {
  if (sender) return compat__parentMessage(sender, payload.text);
  return {
    ...(payload.compat__messageMeta
      ? { meta: payload.compat__messageMeta }
      : undefined),
    ...(payload.authorIsBot || !input.actorIdentityId
      ? undefined
      : { authorIdentityId: input.actorIdentityId }),
  };
}

function compat__parentMessageText(payload: TurnInputPayload): string {
  return normalizeThreadText(
    parentTaskText({
      agentType: payload.parentMessage?.agentType,
      fork: payload.parentMessage?.fork,
      text: payload.text,
    }),
  );
}
