import type { EventTaskFacts } from "@/chat/events/watch-creator";
import {
  WORKSPACE_SNAPSHOT_NAMESPACE,
  WORKSPACE_SNAPSHOT_READY_EVENT,
} from "@/chat/events/workspace-snapshot";
import type { EngineContext } from "@/core/engine-context";
import { findUnreadInputs, type TurnInputRecord } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import {
  switchOnSnapshotReady,
  type SnapshotReadyEvent,
  type SwitchSandbox,
} from "@/chat/sandbox/workspaces/pending-switch";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";
import { inputSource } from "@/turn-records/input-source";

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
        const unread = new Set(
          (await findUnreadInputs(deps, turn.turnId)).map(
            (input) => input.inputId,
          ),
        );
        const outcomes = await switchOnSnapshotReady(deps.app, {
          threadId: turn.threadId,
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
