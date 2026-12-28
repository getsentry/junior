import type { StateAdapter } from "chat";
import { toOptionalString } from "@/chat/coerce";
import { buildThreadStatePatch } from "@/threads/thread-state";
import type { ThreadState } from "@/threads/thread-state";
import { JUNIOR_THREAD_STATE_TTL_MS } from "@/chat/state/ttl";
import type { SandboxRef } from "@/chat/sandbox/ref";

interface ThreadStatePatch {
  conversation?: ThreadState;
  sandboxRef?: SandboxRef | null | undefined;
}

function threadStateKey(threadId: string): string {
  return `thread-state:${threadId}`;
}

function buildThreadStatePayload(
  patch: ThreadStatePatch,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (patch.conversation) {
    Object.assign(payload, buildThreadStatePatch(patch.conversation));
  }
  if (patch.sandboxRef !== undefined) {
    payload["app_sandbox_id"] = patch.sandboxRef?.id ?? "";
    payload["app_sandbox_dependency_profile_hash"] =
      patch.sandboxRef?.profileHash ?? "";
    payload["app_sandbox_workspace_id"] = patch.sandboxRef?.workspaceId ?? "";
    const toolSession = patch.sandboxRef?.toolSession;
    payload["app_sandbox_tool_sandbox_id"] = toolSession?.sandboxId ?? "";
    payload["app_sandbox_tool_session_id"] = toolSession?.sessionId ?? "";
  }
  return payload;
}

async function mergePersistedState(
  app: { state: StateAdapter },
  key: string,
  payload: Record<string, unknown>,
): Promise<void> {
  if (Object.keys(payload).length === 0) {
    return;
  }

  const stateAdapter = app.state;
  await stateAdapter.connect();
  const existing = (await stateAdapter.get<Record<string, unknown>>(key)) ?? {};
  await stateAdapter.set(
    key,
    { ...existing, ...payload },
    JUNIOR_THREAD_STATE_TTL_MS,
  );
}

export function getPersistedSandboxState(
  state: Record<string, unknown>,
): SandboxRef | undefined {
  const id = toOptionalString(state["app_sandbox_id"]);
  if (!id) {
    return undefined;
  }
  const profileHash = toOptionalString(
    state["app_sandbox_dependency_profile_hash"],
  );
  const workspaceId = toOptionalString(state["app_sandbox_workspace_id"]);
  const toolSandboxId = toOptionalString(state["app_sandbox_tool_sandbox_id"]);
  const toolSessionId = toOptionalString(state["app_sandbox_tool_session_id"]);
  return {
    id,
    ...(profileHash ? { profileHash } : undefined),
    ...(workspaceId ? { workspaceId } : undefined),
    ...(toolSandboxId && toolSessionId
      ? { toolSession: { sandboxId: toolSandboxId, sessionId: toolSessionId } }
      : undefined),
  };
}

export async function persistThreadRuntimeState(
  app: { state: StateAdapter },
  threadId: string,
  patch: ThreadStatePatch,
): Promise<void> {
  await mergePersistedState(
    app,
    threadStateKey(threadId),
    buildThreadStatePayload(patch),
  );
}

export async function getPersistedThreadState(
  app: { state: StateAdapter },
  threadId: string,
): Promise<Record<string, unknown>> {
  const stateAdapter = app.state;
  await stateAdapter.connect();
  return (
    (await stateAdapter.get<Record<string, unknown>>(
      threadStateKey(threadId),
    )) ?? {}
  );
}
