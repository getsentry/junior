// Records in a Turn's tool state that the Turn started a child agent, so
// later steps of the same Turn, such as `noReply`, can read it. Core builds
// tools for each step, and the tool state is the store that outlives a step.
import type { ToolState } from "@/chat/tool-support/types";

const CHILD_AGENT_STARTED_OPERATION_KEY = "startAgent:turn_started_child";

/** Record that this Turn started a child agent. */
export async function recordTurnStartedChildAgent(
  state: ToolState,
): Promise<void> {
  await state.setOperationResult(CHILD_AGENT_STARTED_OPERATION_KEY, true);
}

/** Return true when this Turn started a child agent. */
export function turnStartedChildAgent(state: ToolState): boolean {
  return (
    state.getOperationResult<boolean>(CHILD_AGENT_STARTED_OPERATION_KEY) ===
    true
  );
}
