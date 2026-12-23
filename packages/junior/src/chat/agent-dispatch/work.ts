import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { mapBounded } from "@/fan-out";
import type { ThreadStore } from "@/threads/store";
import { credentialContextForActor } from "@/chat/credentials/context";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { type InboundMessage } from "@/turn-steps/inbound-message";
import { appendAndEnqueueInboundMessage } from "@/turn-steps/inbound-append";
import {
  claimDispatchMailboxAppend,
  confirmDispatchMailboxAppend,
  getDispatchThreadId,
  getDispatchInputMessageId,
} from "./store";
import type { DispatchRecord, DispatchTurnContext } from "./types";

export const AGENT_DISPATCH_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type DispatchRoutingContext = Pick<
  DispatchTurnContext,
  "credentialContext" | "dispatch" | "surface"
> & { actor: DispatchRecord["actor"] };

function isAutomationRun(dispatch: Pick<DispatchRecord, "source">): boolean {
  return (
    dispatch.source.kind === "scheduled_automation" ||
    dispatch.source.kind === "event_automation"
  );
}

export function buildDispatchRoutingContext(
  dispatch: DispatchRecord,
): DispatchRoutingContext {
  return {
    actor: dispatch.actor,
    credentialContext: credentialContextForActor(
      dispatch.actor,
      dispatch.credentialSubject,
    ),
    dispatch: {
      actor: dispatch.actor,
      id: dispatch.id,
      metadata: dispatch.metadata,
      plugin: dispatch.plugin,
      replyAttribution: dispatch.replyAttribution,
      outcomes: dispatch.outcomes,
      ...(dispatch.skill ? { skill: dispatch.skill } : undefined),
      ...(isAutomationRun(dispatch) ? { declaresResult: true } : undefined),
    },
    surface: "api",
  };
}

interface EnqueueAgentDispatchOptions {
  threadStore?: ThreadStore;
  nowMs?: number;
}

export function buildAgentDispatchInboundMessage(
  dispatch: DispatchRecord,
  nowMs = Date.now(),
  authorIdentityId?: string,
): InboundMessage {
  return {
    threadId: getDispatchThreadId(dispatch),
    createdAtMs: dispatch.createdAtMs,
    delivery: "defer",
    destination: dispatch.destination,
    inboundMessageId: getDispatchInputMessageId(dispatch.id),
    input: {
      text: "[plugin dispatch]",
      ...(authorIdentityId ? { authorIdentityId } : undefined),
      metadata: {
        dispatchId: dispatch.id,
        kind: "agent_dispatch",
      },
    },
    receivedAtMs: nowMs,
    source: "plugin",
  };
}

export async function enqueueAgentDispatch(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  dispatch: DispatchRecord,
  options: EnqueueAgentDispatchOptions,
): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const claimedDispatch = await claimDispatchMailboxAppend(app, dispatch.id);
  if (!claimedDispatch) {
    return;
  }
  const threadStore = options.threadStore ?? app.stores.threads;
  const threadId = getDispatchThreadId(claimedDispatch);
  const destination = claimedDispatch.destination;
  await threadStore.recordActivity({
    activityAtMs: claimedDispatch.createdAtMs,
    threadId,
    destination,
    kind: isAutomationRun(claimedDispatch) ? "automation" : "thread",
    nowMs,
    source: "plugin",
    sessionSource: claimedDispatch.source,
    ...(claimedDispatch.title ? { title: claimedDispatch.title } : undefined),
  });
  await mapBounded(app.coreRegistrations, async ({ coreHooks }) => {
    await coreHooks?.dispatchThreadReady?.({
      source: claimedDispatch.source,
      threadId,
    });
  });
  if (destination.platform === "slack" && destination.threadTs) {
    await threadStore.claimProviderThreadOwner({
      atMs: nowMs,
      threadId,
      provider: "slack",
      providerDestinationId: destination.channelId,
      providerTenantId: destination.teamId,
      providerThreadId: destination.threadTs,
    });
  }
  await appendAndEnqueueInboundMessage(app, {
    message: buildAgentDispatchInboundMessage(
      claimedDispatch,
      nowMs,
      await resolveActorIdentityId(app, app.sql, claimedDispatch.actor),
    ),
    threadStore: options.threadStore,
  });
  await confirmDispatchMailboxAppend(app, claimedDispatch.id);
}
