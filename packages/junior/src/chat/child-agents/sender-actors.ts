import { mapBounded } from "@/chat/fan-out";
import type { Actor } from "@/chat/actor";
import { sameActorIdentity } from "@/chat/conversations/provenance";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { watchCreatorFor } from "@/chat/events/watch-creator";
import type { AgentRun } from "@/chat/agent/types";
import { actorSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { MailboxTurnWork } from "@/chat/task-execution/mailbox-turn";
import type { InboundMessage } from "@/chat/task-execution/store";
import {
  childAgentInput,
  getChildAgentInputSender,
  isDroppedChildInput,
  readChildInputDropFacts,
} from "./child-input";
import { logDroppedParentMessage, parentMessageText } from "./parent-message";
import { readParentMessage } from "./parent-message-input";

const senderActorMetadataSchema = z.object({ actor: actorSchema });

/**
 * Return the Inbound message author id for results sent by one Actor.
 * `selectContiguousTurnBatch` in `task-execution/worker.ts` puts messages in
 * one attempt only when their author ids and sources match. Mid-Turn drains
 * take only `interrupt` messages, and results are `defer`. So results never
 * share a Turn and its credentials with another Actor or with watch Events.
 * Keep this id unique per Actor if either rule changes. The id is opaque.
 * It keeps the value that earlier releases wrote, because a queued result
 * from before a deploy is checked against it.
 */
export function resultAuthorId(actor: Actor): string {
  switch (actor.platform) {
    case "system":
      return `agent-invocation:system:${actor.name}`;
    case "slack":
      return `agent-invocation:slack:${actor.teamId}:${actor.userId}`;
    default:
      return `agent-invocation:${actor.platform}:${actor.userId}`;
  }
}

/** Read the Actor of the child Turn that a reply or message carries. */
function senderActorFromMetadata(metadata: unknown): Actor | undefined {
  const parsed = senderActorMetadataSchema.safeParse(metadata);
  return parsed.success ? parsed.data.actor : undefined;
}

const servedActorMetadataSchema = z.object({ servedActor: actorSchema });

// The person whose instruction the child's Run served, if any.
function servedActorFromMetadata(metadata: unknown): Actor | undefined {
  const parsed = servedActorMetadataSchema.safeParse(metadata);
  return parsed.success && parsed.data.servedActor.platform !== "system"
    ? parsed.data.servedActor
    : undefined;
}

/**
 * Read the person whose instruction a child's Run served, from its reply or
 * message, when `withSenderActors` would run it as the child's Actor. The
 * parent's action review reads the root Conversation as that person, so a
 * Turn that a result starts can rely on the person's own lines. It never
 * changes the Actor or the credentials of that Turn.
 */
export async function readServedActor(
  message: InboundMessage,
): Promise<Actor | undefined> {
  const input = childAgentInput(message);
  const actor = senderActorFromMetadata(message.input.metadata);
  if (
    !input ||
    !actor ||
    message.input.authorId !== resultAuthorId(actor) ||
    !(await getChildAgentInputSender(message, input))
  ) {
    return undefined;
  }
  return servedActorFromMetadata(message.input.metadata);
}

/**
 * The person whose instruction a Run serves, which its result and messages
 * carry to the parent: the person its child results serve, else the
 * person that `watchCreatorFor` names. A brief with no person names none.
 */
export function runServedActor(
  run: Pick<AgentRun, "actor" | "instruction">,
): Actor | undefined {
  return (
    run.instruction.servedActor ??
    watchCreatorFor({
      actor: run.actor,
      provenance: run.instruction.provenance,
      watch: run.instruction.watch,
    })?.actor
  );
}

/**
 * The person that every input of a Turn serves, or undefined when one input
 * serves none or two serve different people.
 */
export function sharedServedActor(
  actors: readonly (Actor | undefined)[],
): Actor | undefined {
  const [first] = actors;
  return first && actors.every((actor) => sameActorIdentity(actor, first))
    ? first
    : undefined;
}

/**
 * Run each child reply or message as the Actor of the child Turn that sent
 * it, which the input carries, so the parent never gets more authority than
 * that Turn. A parent message from the stored parent runs as the Actor of the
 * parent's Turn, with its grants and text. Input that a Turn with another
 * Actor sent, or that names no child of this Conversation, runs as the Event
 * system Actor. Input that `isDroppedChildInput` drops is left out. Returns
 * undefined when no input is left.
 */
export async function withSenderActors(
  work: MailboxTurnWork,
): Promise<MailboxTurnWork | undefined> {
  if (work.kind !== "mailbox") {
    return work;
  }
  const dropFacts = await readChildInputDropFacts(
    work.batch.map((entry) => entry.message),
  );
  const batch = await mapBounded(work.batch, async (entry) => {
    const parentMessage = readParentMessage(entry.message);
    if (parentMessage) {
      if (isDroppedChildInput(entry.message, dropFacts)) {
        logDroppedParentMessage(entry.message, parentMessage);
        return undefined;
      }
      const text = await parentMessageText(entry.message, parentMessage);
      return {
        ...entry,
        actor: parentMessage.actor,
        requestText: entry.message.input.text.trim(),
        ...(parentMessage.credentialContext
          ? { credentialContext: parentMessage.credentialContext }
          : undefined),
        message: {
          ...entry.message,
          input: { ...entry.message.input, text },
        },
      };
    }
    const input = childAgentInput(entry.message);
    if (!input) {
      return entry;
    }
    if (isDroppedChildInput(entry.message, dropFacts)) {
      return undefined;
    }
    const sender = await getChildAgentInputSender(entry.message, input);
    const actor = senderActorFromMetadata(entry.message.input.metadata);
    if (
      !sender ||
      !actor ||
      entry.message.input.authorId !== resultAuthorId(actor)
    ) {
      return { ...entry, actor: EVENT_SYSTEM_ACTOR };
    }
    const servedActor = servedActorFromMetadata(entry.message.input.metadata);
    return { ...entry, actor, ...(servedActor ? { servedActor } : undefined) };
  });
  const kept = batch.filter((entry) => entry !== undefined);
  return kept.length > 0 ? { kind: "mailbox", batch: kept } : undefined;
}
