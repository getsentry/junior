import type { AppContext } from "@/app/context-types";
import type { Actor } from "@/chat/actor";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { actorSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { InboundMessage } from "@/chat/task-execution/inbound-message";
import { childAgentInput, getChildAgentInputSender } from "./child-input";

const senderActorMetadataSchema = z.object({ actor: actorSchema });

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
