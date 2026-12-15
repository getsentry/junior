import { sameActorIdentity } from "@/threads/provenance";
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

export type InputWatch = { creator: WatchCreator; task: EventTaskFacts };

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
