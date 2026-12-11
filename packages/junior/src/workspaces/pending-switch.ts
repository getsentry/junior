/**
 * A pending switch: a `switchWorkspace` call whose snapshot was still
 * building. The Turn of its ready Event switches the sandbox before the
 * model reads the Event. Each call records its Watch as the latest request,
 * so an older Watch's Event, even one already delivered, does not switch.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  cancelWatch,
  createWatch,
  getWatch,
  listWatches,
  type Watch,
} from "@/chat/events/store";
import { RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS } from "@/chat/events/tool-support";
import type { EventTaskFacts } from "@/chat/events/watch-creator";
import { logException, logWarn } from "@/chat/logging";
import {
  WORKSPACE_SNAPSHOT_FAILED_EVENT,
  WORKSPACE_SNAPSHOT_READY_EVENT,
  workspaceSnapshotWatch,
} from "@/chat/sandbox/snapshot/events";
import { ensureWorkspaceSnapshotBuild } from "@/chat/sandbox/snapshot/job-runner";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { mapBounded } from "@/fan-out";
import { incrementStat } from "@/stats";
import { compat__SNAPSHOT_READY_GUIDANCE } from "./compat__snapshot-ready-guidance";
import { getWorkspace } from "./store";
import type { Workspace } from "./types";

type PendingSwitchApp = Pick<
  AppContext,
  | "catalog"
  | "config"
  | "plugins"
  | "queue"
  | "sandboxProvider"
  | "sql"
  | "state"
>;

const latestRequestKey = (conversationId: string) =>
  `junior:workspace_switch_request:v1:${conversationId}`;

async function latestRequestWatchId(
  app: Pick<AppContext, "state">,
  conversationId: string,
): Promise<string | undefined> {
  const value = await app.state.get(latestRequestKey(conversationId));
  return z.string().safeParse(value).data;
}

/** Switch the Turn's sandbox to a Workspace whose snapshot is ready. */
export type SwitchSandbox = (
  workspace: Workspace,
  signal?: AbortSignal,
) => Promise<void>;

/**
 * Watch a Workspace's snapshot ready and failed Events as its pending
 * switch. Create it before the build can finish: a ready Event is terminal
 * and does not replay for a later Watch.
 */
export async function watchPendingSwitch(
  app: Pick<AppContext, "config" | "state">,
  input: { conversationId: string; workspace: Workspace },
): Promise<Watch> {
  const watch = workspaceSnapshotWatch({
    workspaceId: input.workspace.id,
    workspaceName: input.workspace.name,
  });
  const created = await createWatch(app, {
    conversationId: input.conversationId,
    events: [WORKSPACE_SNAPSHOT_READY_EVENT, WORKSPACE_SNAPSHOT_FAILED_EVENT],
    expiresAtMs: Date.now() + RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS,
    guidance: {
      [WORKSPACE_SNAPSHOT_READY_EVENT]: compat__SNAPSHOT_READY_GUIDANCE,
    },
    intent: `Continue the work that needed Workspace ${input.workspace.name}.`,
    label: watch.label,
    namespace: watch.namespace,
    identifier: watch.identifier,
    resourceType: watch.type,
    switchesWorkspace: true,
  });
  await app.state.set(
    latestRequestKey(input.conversationId),
    created.id,
    RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS,
  );
  return created;
}

/** Cancel the Conversation's pending switches to every other Workspace. */
export async function cancelOtherPendingSwitches(
  app: Pick<AppContext, "config" | "state">,
  input: { conversationId: string; workspaceId: string },
): Promise<void> {
  const watches = await listWatches(app, {
    conversationId: input.conversationId,
  });
  const pending = watches.filter(
    (watch) =>
      watch.switchesWorkspace && watch.identifier !== input.workspaceId,
  );
  await mapBounded(pending, (watch) =>
    cancelWatch(app, { conversationId: input.conversationId, id: watch.id }),
  );
}

/** Stop a pending switch that is no longer needed. */
export async function stopPendingSwitch(
  app: Pick<AppContext, "config" | "state">,
  input: { conversationId: string; id: string },
): Promise<void> {
  try {
    await cancelWatch(app, input);
  } catch (error) {
    logWarn("workspace.snapshot.watch.stop_failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
  }
}

/** Record optional reporting without changing the switch outcome. */
export async function recordWorkspaceSwitch(
  app: Pick<AppContext, "sql">,
  workspace: Workspace,
): Promise<void> {
  try {
    await incrementStat(app, {
      namespace: "junior",
      metric: "workspace_switch",
      name: workspace.id,
    });
  } catch (error) {
    logWarn("workspace.switch.stat.failed", {
      "app.workspace.id": workspace.id,
      "app.workspace.name": workspace.name,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
  }
}

/** One unread snapshot ready Event of a Turn, with its saved task facts. */
export type SnapshotReadyEvent = {
  inputId: string;
  watchId: string;
  facts: EventTaskFacts;
};

/**
 * Switch the sandbox for each ready Event whose Watch is this Conversation's
 * latest switch request. Returns, by input id, the task facts that the
 * model reads in place of the saved ones: the outcome of the switch, which
 * is done, so the main engine's guidance to make the call is dropped.
 */
export async function switchOnSnapshotReady(
  app: PendingSwitchApp,
  input: {
    conversationId: string;
    events: readonly SnapshotReadyEvent[];
    switchSandbox: SwitchSandbox;
    signal: AbortSignal;
  },
): Promise<Map<string, EventTaskFacts>> {
  const switched = new Map<string, EventTaskFacts>();
  const latest = await latestRequestWatchId(app, input.conversationId);
  /* oxlint-disable no-await-in-loop -- Switches run in order, so the last Event's Workspace wins. */
  for (const event of input.events) {
    const watch = await getWatch(app, { id: event.watchId });
    if (!watch?.switchesWorkspace) continue;
    if (watch.conversationId !== input.conversationId) continue;
    const { guidance: _guidance, ...facts } = event.facts;
    switched.set(event.inputId, {
      ...facts,
      ...(watch.id === latest
        ? await switchOutcome(app, { ...input, watch })
        : {
            trustedSummary:
              "A later switchWorkspace call replaced this switch. The sandbox did not change.",
          }),
    });
  }
  /* oxlint-enable no-await-in-loop */
  return switched;
}

async function switchOutcome(
  app: PendingSwitchApp,
  input: {
    conversationId: string;
    switchSandbox: SwitchSandbox;
    signal: AbortSignal;
    watch: Watch;
  },
): Promise<Pick<EventTaskFacts, "trustedSummary" | "externalText">> {
  const workspace = await getWorkspace(
    app,
    app.sql.db(),
    input.watch.identifier,
  );
  if (!workspace) {
    return {
      trustedSummary:
        "The snapshot is ready, but its Workspace was deleted. The sandbox did not change.",
    };
  }
  try {
    await input.switchSandbox(workspace, input.signal);
  } catch (error) {
    input.signal.throwIfAborted();
    if (isWorkspaceSnapshotNotReadyError(error)) {
      await watchPendingSwitch(app, {
        conversationId: input.conversationId,
        workspace,
      });
      await ensureWorkspaceSnapshotBuild(app, { workspace, sendAgain: true });
      return {
        trustedSummary: `The snapshot of Workspace ${workspace.name} must be built again. The sandbox did not change. A new Event reports when the snapshot is ready.`,
      };
    }
    logException(error, "workspace.snapshot_ready.switch_failed", {
      "app.workspace.id": workspace.id,
    });
    return {
      trustedSummary: `The switch to Workspace ${workspace.name} failed. The sandbox did not change.`,
      externalText: error instanceof Error ? error.message : String(error),
    };
  }
  await recordWorkspaceSwitch(app, workspace);
  return {
    trustedSummary: `Switched the sandbox to Workspace ${workspace.name}. Files in the old sandbox do not carry over.`,
  };
}
