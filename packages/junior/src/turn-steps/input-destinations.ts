// Where an input's answer goes. Main posts an Event Turn's text to the
// Conversation's Location when the Turn delivers there, and a gated Turn's
// `reply` there. Ingress reads it when the Event arrives, and
// `event-location.ts` reads it again when the Turn starts.
import {
  exactDestinationKey,
  type Destination,
} from "@sentry/junior-plugin-api";
import {
  deliversToLocation,
  isTopLevel,
  turnBehavior,
} from "@/chat/conversations/kind-behavior";
import type { ConversationStore } from "@/chat/conversations/store";
import type { TurnInputPayload } from "./input-payload";

/** Where an Event input of the Conversation answers, from its Location. */
export async function eventDestinations(
  conversationStore: ConversationStore,
  conversationId: string,
): Promise<{
  destination: Destination | null;
  answerDestinations?: TurnInputPayload["answerDestinations"];
}> {
  const conversation = await conversationStore.get({ conversationId });
  if (!conversation) return { destination: null };
  const { location } = conversation;
  const behavior = turnBehavior({
    kind: conversation.kind,
    hasParent: !isTopLevel(conversation),
    personInput: false,
  });
  const place: Destination | undefined =
    location?.provider === "slack"
      ? {
          platform: "slack",
          teamId: location.teamId,
          channelId: location.channelId,
          ...(location.threadTs ? { threadTs: location.threadTs } : undefined),
        }
      : undefined;
  return {
    destination:
      place && deliversToLocation(behavior, conversation) ? place : null,
    ...(behavior.gated
      ? { answerDestinations: keyedDestinations(place ? [place] : []) }
      : undefined),
  };
}

/** Each place once, in order, so a `reply` posts to a thread once. */
export function keyedDestinations(destinations: Destination[]) {
  const seen = new Set<string>();
  return destinations.flatMap((destination) => {
    const key = exactDestinationKey(destination);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ destination, key }];
  });
}

/** A Destination with its `exactDestinationKey`. */
export function withDestinationKey(destination: Destination | null) {
  return {
    destination,
    destinationKey: destination ? exactDestinationKey(destination) : null,
  };
}
