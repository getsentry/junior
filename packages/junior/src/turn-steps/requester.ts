import type { AppContext } from "@/app/context-types";
import type { Source } from "@sentry/junior-plugin-api";
import { asc, count, eq } from "drizzle-orm";
import { isPersonSource } from "@/threads/kind-behavior";
import {
  agentInstructionProvenance,
  instructionProvenanceFor,
  type ThreadMessageProvenance,
} from "@/threads/provenance";
import {
  credentialContextForActor,
  type CredentialContext,
  type CredentialSubject,
} from "@/chat/credentials/context";
import { combineTurnWatch } from "@/chat/events/turn-watch";
import type { TurnWatch } from "@/chat/events/watch-creator";
import { mapBounded } from "@/fan-out";
import { readTaskInstructions } from "@/chat/task-input";
import { verifiedTimerWatchSubject } from "@/turn-steps/turn-credentials";
import type { EngineContext } from "@/core/engine-context";
import { findInputsReadBefore, findUnreadInputs } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema, type TurnInputPayload } from "./input-payload";
import { inputRequesterIdentityId } from "./input-requester";
import { inputSource } from "./input-source";
import { inputMessageId } from "./input-message";

export function isInstructionInput(source: Source): boolean {
  return isPersonSource(source) || source.kind === "local";
}

export function isAutomationRunInput(source: Source): boolean {
  return (
    source.kind === "scheduled_automation" || source.kind === "event_automation"
  );
}

export function instructionText(
  { text }: Pick<TurnInputPayload, "text">,
  source: Source,
): string {
  if (isAutomationRunInput(source)) {
    return readTaskInstructions(text) ?? "";
  }
  if (source.kind === "parent_message") {
    return text;
  }
  return isInstructionInput(source) ? text : "";
}

export function inputProvenance(input: {
  payload: Pick<TurnInputPayload, "actor" | "agentUpdate">;
  source: Pick<Source, "kind">;
}): ThreadMessageProvenance {
  if (input.source.kind === "parent_message") {
    return agentInstructionProvenance;
  }
  return input.payload.agentUpdate
    ? { authority: "context", actor: input.payload.actor }
    : instructionProvenanceFor(input.payload.actor);
}

export type SourcedTurnInput = {
  actorIdentityId: string | null;
  requesterIdentityId: string | undefined;
  idempotencyKey: string;
  messageId: string;
  payload: TurnInputPayload;
  source: Source;
};

export type TurnRequester = {
  inputs: SourcedTurnInput[];
  requester: SourcedTurnInput;
  credentialContext: CredentialContext;
  watch: TurnWatch | undefined;
};

async function verifiedSubject(
  app: Pick<AppContext, "config" | "sql">,
  threadId: string,
  subject: CredentialSubject | undefined,
): Promise<CredentialSubject | undefined> {
  return subject?.allowedWhen === "timer-watch"
    ? await verifiedTimerWatchSubject(app, threadId, subject, false)
    : subject;
}

async function delegatedSubject(
  app: Pick<AppContext, "config" | "sql">,
  threadId: string,
  inputs: SourcedTurnInput[],
  requester: SourcedTurnInput,
): Promise<CredentialSubject | undefined> {
  if (requester.payload.actor.platform !== "system") return undefined;
  const subjects = await mapBounded(inputs, ({ payload }) =>
    verifiedSubject(app, threadId, payload.credentialSubject),
  );
  const subject = subjects[inputs.indexOf(requester)];
  return subject && subjects.every((each) => each?.userId === subject.userId)
    ? subject
    : undefined;
}

function pickRequester<T extends { source: Source }>(inputs: T[]) {
  return (
    inputs.filter(({ source }) => isInstructionInput(source)).at(-1) ??
    inputs.at(-1)
  );
}

export async function findTurnRequesterSource(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "turnId">,
): Promise<Source | undefined> {
  const inputs = await executor
    .db()
    .select({ source: juniorTurnInbox.source })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turn.turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
  return pickRequester(
    inputs.map((input) => ({ source: inputSource(input.source) })),
  )?.source;
}

export async function findStepRequesterSource(
  ctx: Pick<EngineContext, "executor">,
  args: { turnId: string; seq: number },
): Promise<Source | undefined> {
  const inputs = await findInputsReadBefore(ctx, args);
  return pickRequester(
    inputs.map((input) => ({ source: inputSource(input.source) })),
  )?.source;
}

export async function findTurnRequester(
  {
    app,
    executor,
  }: Pick<EngineContext, "executor"> & {
    app: Pick<AppContext, "config" | "sql">;
  },
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
): Promise<TurnRequester> {
  const rows = await executor
    .db()
    .select({
      actorIdentityId: juniorTurnInbox.actorIdentityId,
      requesterIdentityId: juniorTurnInbox.requesterIdentityId,
      idempotencyKey: juniorTurnInbox.idempotencyKey,
      inputId: juniorTurnInbox.id,
      payload: juniorTurnInbox.payload,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turn.turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
  const inputs = rows.map(({ inputId, ...row }) => {
    const payload = turnInputPayloadSchema.parse(row.payload);
    return {
      ...row,
      requesterIdentityId: inputRequesterIdentityId({
        ...row,
        actor: payload.actor,
      }),
      messageId: inputMessageId({ inputId, payload: row.payload }),
      payload,
      source: inputSource(row.source),
    };
  });
  const requester = pickRequester(inputs);
  if (!requester) {
    throw new Error(`Turn ${turn.turnId} has no inputs`);
  }
  const subject = await delegatedSubject(app, turn.threadId, inputs, requester);
  return {
    inputs,
    requester,
    credentialContext:
      requester.payload.parentMessage?.credentialContext ??
      credentialContextForActor(requester.payload.actor, subject),
    watch: combineTurnWatch(inputs.map(({ payload }) => payload.watch)),
  };
}

export async function readsFirstTurnInputs(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "turnId">,
  inputs: readonly unknown[],
): Promise<boolean> {
  if (inputs.length === 0) return false;
  const [row] = await executor
    .db()
    .select({ placed: count() })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turn.turnId));
  const unread = await findUnreadInputs({ executor }, turn.turnId);
  return unread.length >= (row?.placed ?? 0);
}
