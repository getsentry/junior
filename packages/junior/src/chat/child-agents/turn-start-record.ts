import type { ToolState } from "@/chat/tool-support/types";

const CHILD_AGENT_STARTED_OPERATION_KEY = "startAgent:turn_started_child";

export async function recordTurnStartedChildAgent(
  state: ToolState,
): Promise<void> {
  await state.setOperationResult(CHILD_AGENT_STARTED_OPERATION_KEY, true);
}

export function turnStartedChildAgent(state: ToolState): boolean {
  return (
    state.getOperationResult<boolean>(CHILD_AGENT_STARTED_OPERATION_KEY) ===
    true
  );
}
