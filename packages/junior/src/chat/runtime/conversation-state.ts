import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import type { Destination } from "@sentry/junior-plugin-api";
import { toOptionalString } from "@/chat/coerce";
import { createDurableLocationConfigurationService } from "@/chat/configuration/sql";
import type { LocationConfigurationService } from "@/chat/configuration/types";
import { buildConversationStatePatch } from "@/chat/state/conversation";
import type { ConversationState } from "@/chat/state/conversation";
import { persistConversationMessages } from "@/conversations/messages";
import { JUNIOR_STATE_TTL_MS } from "@/chat/state/ttl";
import type { SandboxRef } from "@/chat/sandbox/ref";

export interface ConversationStatePatch {
  conversation?: ConversationState;
  sandboxRef?: SandboxRef | null | undefined;
}

function threadStateKey(threadId: string): string {
  return `thread-state:${threadId}`;
}

function channelStateKey(channelId: string): string {
  return `channel-state:${channelId}`;
}

function buildConversationStatePayload(
  patch: ConversationStatePatch,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (patch.conversation) {
    Object.assign(payload, buildConversationStatePatch(patch.conversation));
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

/**
 * Merge a payload into thread scratch with Junior's TTL.
 *
 * Chat SDK state writes hardcode a 30-day TTL. This boundary owns Junior's
 * shorter retention policy for the same scratch keys.
 */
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
  await stateAdapter.set(key, { ...existing, ...payload }, JUNIOR_STATE_TTL_MS);
}

/** Extract persisted sandbox metadata from thread state payload. */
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

/** Persist only the Redis-backed runtime scratch in a thread-state patch. */
export async function persistConversationRuntimeState(
  app: { state: StateAdapter },
  conversationId: string,
  patch: ConversationStatePatch,
): Promise<void> {
  await mergePersistedState(
    app,
    threadStateKey(conversationId),
    buildConversationStatePayload(patch),
  );
}

/** Load the persisted state payload for a thread without requiring a Chat singleton. */
export async function getPersistedConversationState(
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

/** Persist a thread-state patch by thread id without constructing a Chat thread. */
export async function persistConversationState(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  threadId: string,
  patch: ConversationStatePatch,
): Promise<void> {
  // The visible transcript is durable in SQL, keyed by the conversation id
  // (which is the thread id here); keep it in sync at this id-based persist
  // boundary so scratch and transcript never diverge.
  if (patch.conversation) {
    await persistConversationMessages(app, {
      conversation: patch.conversation,
      conversationId: threadId,
    });
  }

  await mergePersistedState(
    app,
    threadStateKey(threadId),
    buildConversationStatePayload(patch),
  );
}

/** Load legacy Redis-backed channel state during the SQL cutover. */
async function getLegacyChannelState(
  app: { state: StateAdapter },
  channelId: string,
): Promise<Record<string, unknown>> {
  const stateAdapter = app.state;
  await stateAdapter.connect();
  return (
    (await stateAdapter.get<Record<string, unknown>>(
      channelStateKey(channelId),
    )) ?? {}
  );
}

/**
 * Resolve durable location configuration.
 *
 * Slack still reads the old channel-id Redis bag once during cutover.
 */
export function getLocationConfigurationService(
  app: Pick<AppContext, "sql" | "state">,
  destination: Destination,
): LocationConfigurationService {
  if (destination.platform !== "slack") {
    throw new Error("Location configuration requires a Slack Location");
  }
  return createDurableLocationConfigurationService({
    destination,
    db: app.sql.db(),
    loadLegacy: async () =>
      await getLegacyChannelState(app, destination.channelId),
  });
}
