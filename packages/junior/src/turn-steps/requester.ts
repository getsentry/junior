// The requester of a core Turn: the input whose Actor and Source every step
// acts for. The sandbox's credentials, the plugin hook context, and the action
// review all take it from here, so an Event carried into a person's Turn never
// acts for the person.
import type { Source } from "@sentry/junior-plugin-api";
import { asc, eq } from "drizzle-orm";
import { isPersonSource } from "@/chat/conversations/kind-behavior";
import type { EngineContext } from "@/core/engine-context";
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

/** The Turn's inputs, oldest first as core orders them, and its requester. */
export type TurnRequester = {
  inputs: SourcedTurnInput[];
  requester: SourcedTurnInput;
};

/**
 * Reads the Turn's inputs and picks its requester: the newest instruction
 * input, else the newest input.
 */
export async function findTurnRequester(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<TurnRequester> {
  const rows = await executor
    .db()
    .select({
      actorIdentityId: juniorTurnInbox.actorIdentityId,
      payload: juniorTurnInbox.payload,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
  const inputs = rows.map((row) => ({
    ...row,
    payload: turnInputPayloadSchema.parse(row.payload),
  }));
  const requester =
    inputs.filter(({ source }) => isInstructionInput(source)).at(-1) ??
    inputs.at(-1);
  if (!requester) {
    throw new Error(`Turn ${turnId} has no inputs`);
  }
  return { inputs, requester };
}
