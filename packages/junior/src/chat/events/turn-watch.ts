/**
 * Read the Watch that started a Turn (`follows-instruction`).
 */
import { sameActorIdentity } from "@/chat/conversations/provenance";
import { isEventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import { readEventTaskFacts } from "@/chat/events/notification";
import {
  watchCreatorSchema,
  type EventTaskFacts,
  type TurnWatch,
  type WatchCreator,
} from "@/chat/events/watch-creator";
import type { InboundMessage } from "@/chat/task-execution/store";

function sameCreator(left: WatchCreator, right: WatchCreator): boolean {
  return (
    left.brief === right.brief &&
    left.plugin === right.plugin &&
    (left.actor || right.actor
      ? sameActorIdentity(left.actor, right.actor)
      : true)
  );
}

/** One input's Watch: who set it, and its Event's saved task facts. */
export type InputWatch = { creator: WatchCreator; task: EventTaskFacts };

/**
 * Combine the Watch of each input of a Turn into the Turn's Watch. Returns
 * nothing when an input has no Watch, or when the Watches have different
 * creators: such a Turn keeps every Event as context.
 */
export function combineTurnWatch(
  inputs: ReadonlyArray<InputWatch | undefined>,
): TurnWatch | undefined {
  let creator: WatchCreator | undefined;
  const events: TurnWatch["events"] = [];
  for (const input of inputs) {
    if (!input) return undefined;
    if (creator && !sameCreator(creator, input.creator)) return undefined;
    creator = input.creator;
    events.push(input.task);
  }
  return creator ? { creator, events } : undefined;
}

/**
 * Read the Watch of a Turn that Watch Events started, from the creator that
 * delivery copied from each Watch and the saved task facts.
 */
export function readTurnWatch(
  messages: readonly InboundMessage[],
): TurnWatch | undefined {
  return combineTurnWatch(
    messages.map((message) => {
      const metadata = message.input.metadata;
      if (!isEventMailboxMetadata(metadata)) return undefined;
      const parsed = watchCreatorSchema.safeParse(metadata.watchCreator);
      const task = readEventTaskFacts(message)?.facts;
      return parsed.success && task
        ? { creator: parsed.data, task }
        : undefined;
    }),
  );
}
