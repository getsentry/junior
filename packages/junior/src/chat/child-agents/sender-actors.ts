import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/chat/fan-out";
import type { Actor } from "@/chat/actor";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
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

/**
 * The Actor that a child's reply or message runs as in its parent: the Actor
 * of the child Turn that sent it, which the input carries, when the input
 * names a child of this Conversation and has that Actor's author id. Other
 * child input runs as the Event system Actor. Undefined for input that no
 * child agent sent.
 */
export async function childInputActor(
  app: Pick<AppContext, "sql" | "stores">,
  message: InboundMessage,
): Promise<Actor | undefined> {
  const input = childAgentInput(message);
  if (!input) {
    return undefined;
  }
  const sender = await getChildAgentInputSender(app, message, input);
  const actor = senderActorFromMetadata(message.input.metadata);
  return sender && actor && message.input.authorId === resultAuthorId(actor)
    ? actor
    : EVENT_SYSTEM_ACTOR;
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
  app: Pick<AppContext, "sql" | "stores">,
  work: MailboxTurnWork,
): Promise<MailboxTurnWork | undefined> {
  if (work.kind !== "mailbox") {
    return work;
  }
  const dropFacts = await readChildInputDropFacts(
    app,
    work.batch.map((entry) => entry.message),
  );
  const batch = await mapBounded(work.batch, async (entry) => {
    const parentMessage = readParentMessage(entry.message);
    if (parentMessage) {
      if (isDroppedChildInput(entry.message, dropFacts)) {
        logDroppedParentMessage(entry.message, parentMessage);
        return undefined;
      }
      const text = await parentMessageText(app, entry.message, parentMessage);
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
    if (!childAgentInput(entry.message)) {
      return entry;
    }
    if (isDroppedChildInput(entry.message, dropFacts)) {
      return undefined;
    }
    const actor = await childInputActor(app, entry.message);
    return actor ? { ...entry, actor } : entry;
  });
  const kept = batch.filter((entry) => entry !== undefined);
  return kept.length > 0 ? { kind: "mailbox", batch: kept } : undefined;
}
