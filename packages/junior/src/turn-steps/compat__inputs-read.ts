import { and, asc, eq, isNotNull, isNull, type SQL } from "drizzle-orm";
import { compat__recordCoreProgress } from "@/threads/sql/compat__core-work";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorTurnInbox,
} from "@/db/schema";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { projectThreadMessages } from "@/threads/message-projection";
import { turnStartedKey } from "@/threads/turn-keys";
import { NON_TEXT_MESSAGE_TEXT } from "@/chat/runtime/thread-message";
import {
  latestThreadMessageSeq,
  normalizeThreadText,
} from "@/chat/services/thread-memory";
import type { EngineContext } from "@/core/engine-context";
import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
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
        turn.threadId,
        inputs,
      )),
    },
  };
  await executor.transaction(async () => {
    await createSqlThreadEventStore(executor, state).append(turn.threadId, [
      started,
    ]);
    await compat__recordCoreProgress(
      executor.db(),
      turn.threadId,
      started.createdAtMs,
    );
    await compat__setChildActor({ executor }, turn.threadId, inputs[0]);
  });
}

async function compat__setChildActor(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  input: Pick<UnreadInput, "actorIdentityId"> | undefined,
): Promise<void> {
  if (!input?.actorIdentityId) {
    return;
  }
  await executor
    .db()
    .update(juniorThreads)
    .set({
      actorIdentityId: input.actorIdentityId,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        eq(juniorThreads.threadId, threadId),
        isNotNull(juniorThreads.parentThreadId),
        isNull(juniorThreads.actorIdentityId),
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

async function threadContextCursor(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
  inputs: UnreadInput[],
): Promise<{ threadContextThroughSeq?: number }> {
  const later = new Set(
    inputs
      .filter((input) => inputSource(input.source).kind !== "slack")
      .map(compat__personMessageId),
  );
  const history = await createSqlThreadEventStore(
    executor,
    state,
  ).loadMessageHistory(threadId);
  const seq = latestThreadMessageSeq({
    messages: projectThreadMessages(history).filter(
      (message) => !later.has(message.id),
    ),
  });
  return seq === undefined ? {} : { threadContextThroughSeq: seq };
}

export async function compat__unwrittenInputEvents(
  { executor }: Pick<EngineContext, "executor">,
  turnIdOf: (firstInputId: string) => string,
  where: SQL | undefined,
  skippedReason: string | undefined,
) {
  const rows = await executor
    .db()
    .select({
      inputId: juniorTurnInbox.id,
      actorIdentityId: juniorTurnInbox.actorIdentityId,
      payload: juniorTurnInbox.payload,
      sentAt: juniorTurnInbox.sentAt,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(where)
    .orderBy(
      asc(juniorTurnInbox.sentAt),
      asc(juniorTurnInbox.createdAt),
      asc(juniorTurnInbox.idempotencyKey),
    );
  const [first] = rows;
  if (!first) {
    return undefined;
  }
  const turnId = turnIdOf(first.inputId);
  const messages = rows.map((row, index) => {
    const message = compat__inputMessageEvent(row, index === 0);
    return skippedReason
      ? {
          ...message,
          data: {
            ...message.data,
            meta: { ...message.data.meta, replied: false, skippedReason },
          },
        }
      : message;
  });
  return {
    turnId,
    events: [
      ...messages,
      {
        idempotencyKey: turnStartedKey(turnId),
        createdAtMs: Date.now(),
        data: {
          type: "turn_started" as const,
          turnId,
          inputMessageIds: rows.map(compat__personMessageId),
          surface:
            inputSource(first.source).kind === "slack"
              ? ("slack" as const)
              : ("api" as const),
        },
      },
    ],
  };
}

export async function compat__hasWrittenTurnStart(
  { executor }: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
): Promise<boolean> {
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.threadId),
        eq(juniorThreadEvents.idempotencyKey, turnStartedKey(turn.turnId)),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function turnSurface(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<"slack" | "api"> {
  const destination = await findTurnDestination({ executor }, turnId);
  return destination?.["platform"] === "slack" ? "slack" : "api";
}
