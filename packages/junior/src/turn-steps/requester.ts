// The requester of a core Turn: the input whose Actor and Source every step
// acts for. The sandbox's credentials, the plugin hook context, and the action
// review all take it from here, so an Event carried into a person's Turn never
// acts for the person.
import type { AppContext } from "@/app/context-types";
import type { Source } from "@sentry/junior-plugin-api";
import { asc, count, eq } from "drizzle-orm";
import { isPersonSource } from "@/chat/conversations/kind-behavior";
import {
  credentialContextForActor,
  type CredentialContext,
  type CredentialSubject,
} from "@/chat/credentials/context";
import { mapBounded } from "@/chat/fan-out";
import { verifiedTimerWatchSubject } from "@/chat/task-execution/turn-credentials";
import type { EngineContext } from "@/core/engine-context";
import { findUnreadInputs, type UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTurnInbox } from "@/db/schema";
import { turnInputPayloadSchema, type TurnInputPayload } from "./input-payload";

/**
 * True when the input from this Source is a person's instruction: a person
 * Source's, or the local CLI's, whose text main also sends as a person's.
 */
export function isInstructionInput(source: Source): boolean {
  return isPersonSource(source) || source.kind === "local";
}

/** An input of a Turn, with what a step needs to act for its Actor. */
export type SourcedTurnInput = {
  actorIdentityId: string;
  payload: TurnInputPayload;
  source: Source;
};

/**
 * The Turn's inputs, oldest first as core orders them, its requester, and
 * the credentials that the requester acts with.
 */
export type TurnRequester = {
  inputs: SourcedTurnInput[];
  requester: SourcedTurnInput;
  credentialContext: CredentialContext;
};

// A timer's subject is checked again at each step, as main checks it again
// at each resume. Core takes no parent messages, so it is never an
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
      payload: juniorTurnInbox.payload,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turn.turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
  const inputs = rows.map((row) => ({
    ...row,
    payload: turnInputPayloadSchema.parse(row.payload),
  }));
  const requester =
    inputs.filter(({ source }) => isInstructionInput(source)).at(-1) ??
    inputs.at(-1);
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
    credentialContext: credentialContextForActor(
      requester.payload.actor,
      subject,
    ),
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
  inputs: UnreadInput[],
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
