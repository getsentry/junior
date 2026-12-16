import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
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
 * Keep the sender id stable across deploys. Both the initial batch and
 * the Lead's mid-Turn drain check it before they use the Actor's grants.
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

function senderActorFromMetadata(metadata: unknown): Actor | undefined {
  const parsed = senderActorMetadataSchema.safeParse(metadata);
  return parsed.success ? parsed.data.actor : undefined;
}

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
