// A pending switch on core Turns (`workspaces/pending-switch.ts`): the step
// switches the sandbox for each unread snapshot ready Event of one before
// its model request, and the prompt shows that Event with the outcome. It
// runs in the step, not where the Event arrives, because the switch needs
// the Turn's sandbox and its requester's credentials.
import type { EventTaskFacts } from "@/chat/events/watch-creator";
import {
  WORKSPACE_SNAPSHOT_NAMESPACE,
  WORKSPACE_SNAPSHOT_READY_EVENT,
} from "@/chat/sandbox/snapshot/events";
import type { EngineContext } from "@/core/engine-context";
import { findUnreadInputs, type TurnInputRecord } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  switchOnSnapshotReady,
  type SnapshotReadyEvent,
  type SwitchSandbox,
} from "@/workspaces/pending-switch";
import { turnInputPayloadSchema } from "./input-payload";
import { inputSource } from "./input-source";

function snapshotReadyEvents(
  inputs: readonly TurnInputRecord[],
): SnapshotReadyEvent[] {
  return inputs.flatMap((input) => {
    const source = inputSource(input.source);
    if (
      source.kind !== "event" ||
      source.namespace !== WORKSPACE_SNAPSHOT_NAMESPACE ||
      source.eventType !== WORKSPACE_SNAPSHOT_READY_EVENT
    ) {
      return [];
    }
    const { eventTask } = turnInputPayloadSchema.parse(input.payload);
    return eventTask ? [{ inputId: input.inputId, ...eventTask }] : [];
  });
}

/**
 * The pending switches of one step. `beforeRequest` switches once, for the
 * snapshot ready Events among the Turn's unread inputs, and `facts` then
 * holds the task facts that the prompt shows for each, by input id.
 */
export function stepPendingSwitches(
  deps: Pick<EngineContext, "executor"> & {
    app: Parameters<typeof switchOnSnapshotReady>[0];
  },
  turn: ClaimedTurn,
  inputs: readonly TurnInputRecord[],
  switchSandbox: SwitchSandbox,
): {
  facts: ReadonlyMap<string, EventTaskFacts>;
  beforeRequest(signal: AbortSignal): Promise<void>;
} {
  const events = snapshotReadyEvents(inputs);
  const facts = new Map<string, EventTaskFacts>();
  let switched: Promise<void> | undefined;
  return {
    facts,
    beforeRequest(signal) {
      if (events.length === 0) return Promise.resolve();
      switched ??= (async () => {
        // A read Event switched in an earlier step.
        const unread = new Set(
          (await findUnreadInputs(deps, turn.turnId)).map(
            (input) => input.inputId,
          ),
        );
        const outcomes = await switchOnSnapshotReady(deps.app, {
          conversationId: turn.conversationId,
          events: events.filter((event) => unread.has(event.inputId)),
          switchSandbox,
          signal,
        });
        for (const [inputId, outcome] of outcomes) facts.set(inputId, outcome);
      })();
      return switched;
    },
  };
}
