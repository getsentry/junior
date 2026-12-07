// The requester of a core Turn: the input whose Actor and Source every step
// acts for. The sandbox's credentials, the plugin hook context, and the action
// review all take it from here.
import type { AppContext } from "@/app/context-types";
import type { Source } from "@sentry/junior-plugin-api";
import { asc, count, eq } from "drizzle-orm";
import { isPersonSource } from "@/chat/conversations/kind-behavior";
import {
  agentInstructionProvenance,
  instructionProvenanceFor,
  type ConversationMessageProvenance,
} from "@/chat/conversations/provenance";
import {
  credentialContextForActor,
  type CredentialContext,
  type CredentialSubject,
} from "@/chat/credentials/context";
import { combineTurnWatch } from "@/chat/events/turn-watch";
import type { TurnWatch } from "@/chat/events/watch-creator";
import { mapBounded } from "@/core/fan-out";
import { readTaskInstructions } from "@/chat/task-input";
import { verifiedTimerWatchSubject } from "@/chat/task-execution/turn-credentials";
import type { EngineContext } from "@/core/engine-context";
import { findInputsReadBefore, findUnreadInputs } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema, type TurnInputPayload } from "./input-payload";
import { inputSource } from "./input-source";

/**
 * True when the input from this Source is a person's instruction: a person
 * Source's, or the local CLI's, whose text main also sends as a person's.
 */
export function isInstructionInput(source: Source): boolean {
  return isPersonSource(source) || source.kind === "local";
}

/** True when the input is an Automation run's dispatch. */
export function isAutomationRunInput(source: Source): boolean {
  return (
    source.kind === "scheduled_automation" || source.kind === "event_automation"
  );
}

/**
 * The text that an input's author asked for, as main's request text: a
 * person's or the CLI's text, a parent agent's task or message, or the
 * instructions of an Automation run. The task and Event text around an
 * Automation's instructions asks nothing.
 */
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

/**
 * The authority of an input's text. A parent agent wrote a parent message,
 * so it is an instruction with no Actor, as on main. A child agent's reply
 * or message is context with its Actor: data, not that person's
 * instruction. Any other input is its Actor's instruction.
 */
export function inputProvenance(input: {
  payload: Pick<TurnInputPayload, "actor" | "agentUpdate">;
  source: Pick<Source, "kind">;
}): ConversationMessageProvenance {
  if (input.source.kind === "parent_message") {
    return agentInstructionProvenance;
  }
  return input.payload.agentUpdate
    ? { authority: "context", actor: input.payload.actor }
    : instructionProvenanceFor(input.payload.actor);
}

/** An input of a Turn, with what a step needs to act for its Actor. */
export type SourcedTurnInput = {
  /** Null when the input's author has no Identity. */
  actorIdentityId: string | null;
  /** The input's key in its Conversation, which binds its sealed fields. */
  idempotencyKey: string;
  payload: TurnInputPayload;
  source: Source;
};

/**
 * The Turn's inputs, oldest first as core orders them, its requester, the
 * credentials that the requester acts with, and the Watch that started it.
 */
export type TurnRequester = {
  inputs: SourcedTurnInput[];
  requester: SourcedTurnInput;
  credentialContext: CredentialContext;
  /** Set only when every input is an Event of Watches with one creator. */
  watch: TurnWatch | undefined;
};

// A timer's subject is checked again at each step, as main checks it again
// at each resume. It comes from this Conversation's own inputs, never an
// ancestor's. A dispatch's subject is used as stored, as main's dispatch run
// uses its record.
async function verifiedSubject(
  app: Pick<AppContext, "config" | "sql">,
  conversationId: string,
  subject: CredentialSubject | undefined,
): Promise<CredentialSubject | undefined> {
  return subject?.allowedWhen === "timer-watch"
    ? await verifiedTimerWatchSubject(app, conversationId, subject, false)
    : subject;
}

// Main's rule: a system Turn acts with a delegated subject only when every
// input carries a valid one for the same user. A person acts as themselves.
async function delegatedSubject(
  app: Pick<AppContext, "config" | "sql">,
  conversationId: string,
  inputs: SourcedTurnInput[],
  requester: SourcedTurnInput,
): Promise<CredentialSubject | undefined> {
  if (requester.payload.actor.platform !== "system") return undefined;
  const subjects = await mapBounded(inputs, ({ payload }) =>
    verifiedSubject(app, conversationId, payload.credentialSubject),
  );
  const subject = subjects[inputs.indexOf(requester)];
  return subject && subjects.every((each) => each?.userId === subject.userId)
    ? subject
    : undefined;
}

// The newest instruction input, else the newest input.
function pickRequester<T extends { source: Source }>(inputs: T[]) {
  return (
    inputs.filter(({ source }) => isInstructionInput(source)).at(-1) ??
    inputs.at(-1)
  );
}

/**
 * Reads the Source of the Turn's requester, or undefined when the Turn has no
 * inputs, such as a Turn that supersedes another before any input reaches it.
 */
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

/**
 * Reads the Source of the requester of the Turn's step that wrote the history
 * event at `seq`: picked from the inputs read before it, as that step read
 * them. Undefined when it read none.
 */
export async function findStepRequesterSource(
  ctx: Pick<EngineContext, "executor">,
  args: { turnId: string; seq: number },
): Promise<Source | undefined> {
  const inputs = await findInputsReadBefore(ctx, args);
  return pickRequester(
    inputs.map((input) => ({ source: inputSource(input.source) })),
  )?.source;
}

/**
 * Reads the Turn's inputs and picks its requester: the newest instruction
 * input, else the newest input. Its credentials carry the delegated subject
 * that every input shares, if any.
 */
export async function findTurnRequester(
  {
    app,
    executor,
  }: Pick<EngineContext, "executor"> & {
    app: Pick<AppContext, "config" | "sql">;
  },
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
): Promise<TurnRequester> {
  const rows = await executor
    .db()
    .select({
      actorIdentityId: juniorTurnInbox.actorIdentityId,
      idempotencyKey: juniorTurnInbox.idempotencyKey,
      payload: juniorTurnInbox.payload,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turn.turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
  const inputs = rows.map((row) => ({
    ...row,
    payload: turnInputPayloadSchema.parse(row.payload),
    source: inputSource(row.source),
  }));
  const requester = pickRequester(inputs);
  if (!requester) {
    throw new Error(`Turn ${turn.turnId} has no inputs`);
  }
  const subject = await delegatedSubject(
    app,
    turn.conversationId,
    inputs,
    requester,
  );
  return {
    inputs,
    requester,
    // As on main, a parent message acts with the credentials of the parent's
    // Turn.
    credentialContext:
      requester.payload.parentMessage?.credentialContext ??
      credentialContextForActor(requester.payload.actor, subject),
    watch: combineTurnWatch(inputs.map(({ payload }) => payload.watch)),
  };
}

/**
 * Whether a step reads the Turn's first inputs: it reads some, and no input
 * of the Turn is read yet. It need not be step 0, which can close an earlier
 * Turn's dangling tool calls and read none.
 */
export async function readsFirstTurnInputs(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "turnId">,
  inputs: readonly unknown[],
): Promise<boolean> {
  if (inputs.length === 0) return false;
  // `inputs` is the step's snapshot, and an input can join the Turn after
  // it, so count both now. Only a commit reads inputs, and none runs during
  // this step, so placed first and unread second cannot undercount.
  const [row] = await executor
    .db()
    .select({ placed: count() })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turn.turnId));
  const unread = await findUnreadInputs({ executor }, turn.turnId);
  return unread.length >= (row?.placed ?? 0);
}
