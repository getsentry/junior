import {
  exactDestinationKey,
  type Destination,
} from "@sentry/junior-plugin-api";
import {
  deliversToLocation,
  isTopLevel,
  turnBehavior,
} from "@/threads/kind-behavior";
import type { ThreadStore } from "@/threads/store";
import type { TurnInputPayload } from "./input-payload";

export async function eventDestinations(
  conversationStore: ThreadStore,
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

export function keyedDestinations(destinations: Destination[]) {
  const seen = new Set<string>();
  return destinations.flatMap((destination) => {
    const key = exactDestinationKey(destination);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ destination, key }];
  });
}

export function withDestinationKey(destination: Destination | null) {
  return {
    destination,
    destinationKey: destination ? exactDestinationKey(destination) : null,
  };
}
