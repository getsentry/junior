import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { Actor } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/events/agent-event-type";
import type { AgentUpdate } from "@/threads/turn-update";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { findMatchingWatches, type Watch } from "@/chat/events/store";
import { logException } from "@/chat/logging";
import { updateEventKey, type UpdateKey } from "@/chat/events/agent-events";

export type MatchedWatch = { eventType: string; watch: Watch };

export async function findUpdateWatches(
  app: Pick<BaseContext, "config" | "state">,
  threadId: string,
  nowMs: number,
  state: StateAdapter | undefined,
): Promise<MatchedWatch[]> {
  const watches = await findMatchingWatches(app, {
    eventType: AGENT_UPDATE_EVENT_TYPE,
    identifier: threadId,
    namespace: CORE_EVENT_NAMESPACE,
    nowMs,
    state,
  });
  return watches.map((watch) => ({
    eventType: AGENT_UPDATE_EVENT_TYPE,
    watch,
  }));
}

export async function publishAgentUpdate(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  key: UpdateKey,
  options: {
    nowMs?: number;
    skip?: () => Promise<boolean>;
    starter?: Actor | false;
    state?: StateAdapter | undefined;
    update: () => Promise<AgentUpdate | undefined>;
  },
): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const eventKey = updateEventKey(threadId, key);
  let update: Promise<AgentUpdate | undefined> | undefined;
  const readUpdate = () => (update ??= options.update());
  const delivery = () => import("@/chat/child-agents/agent-update-delivery");
  if (options.starter !== false) {
    const { deliverToStarter } = await delivery();
    await deliverToStarter(app, {
      actor: options.starter,
      threadId,
      key,
      nowMs,
      state: options.state,
      update: readUpdate,
    });
  }
  try {
    const watches = await findUpdateWatches(
      app,
      threadId,
      nowMs,
      options.state,
    );
    if (watches.length === 0 || (await options.skip?.())) return;
    const ready = await readUpdate();
    if (!ready) return;
    const { deliverAgentUpdate } = await delivery();
    await deliverAgentUpdate(app, {
      threadId,
      eventKey,
      nowMs,
      state: options.state,
      update: ready,
      watches,
    });
  } catch (error) {
    logException(error, "conversation.watch.publish.failed", {
      "app.conversation.id": threadId,
      "app.event.event_type": AGENT_UPDATE_EVENT_TYPE,
    });
  }
}
