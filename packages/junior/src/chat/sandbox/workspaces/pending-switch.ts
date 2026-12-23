import * as z from "zod";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import type { BaseContext } from "@/base-context";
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
} from "@/chat/events/workspace-snapshot";
import { ensureWorkspaceSnapshotBuild } from "@/chat/sandbox/snapshot/ensure-build";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { mapBounded } from "@/fan-out";
import { incrementStat } from "@/stats";
import { getWorkspace } from "@/chat/sandbox/workspaces/store";
import type { Workspace } from "@/chat/sandbox/workspaces/types";

type PendingSwitchApp = Pick<
  BaseContext,
  "config" | "sql" | "state" | "queue"
> &
  Pick<PluginsContext, "plugins" | "catalog"> &
  SandboxContext;

const latestRequestKey = (threadId: string) =>
  `junior:workspace_switch_request:v1:${threadId}`;

async function latestRequestWatchId(
  app: Pick<BaseContext, "state">,
  threadId: string,
): Promise<string | undefined> {
  const value = await app.state.get(latestRequestKey(threadId));
  return z.string().safeParse(value).data;
}

export type SwitchSandbox = (
  workspace: Workspace,
  signal?: AbortSignal,
) => Promise<void>;

export async function watchPendingSwitch(
  app: Pick<BaseContext, "config" | "state">,
  input: { threadId: string; workspace: Workspace },
): Promise<Watch> {
  const watch = workspaceSnapshotWatch({
    workspaceId: input.workspace.id,
    workspaceName: input.workspace.name,
  });
  const created = await createWatch(app, {
    threadId: input.threadId,
    events: [WORKSPACE_SNAPSHOT_READY_EVENT, WORKSPACE_SNAPSHOT_FAILED_EVENT],
    expiresAtMs: Date.now() + RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS,
    intent: `Continue the work that needed Workspace ${input.workspace.name}.`,
    label: watch.label,
    namespace: watch.namespace,
    identifier: watch.identifier,
    resourceType: watch.type,
    switchesWorkspace: true,
  });
  await app.state.set(
    latestRequestKey(input.threadId),
    created.id,
    RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS,
  );
  return created;
}

export async function cancelOtherPendingSwitches(
  app: Pick<BaseContext, "config" | "state">,
  input: { threadId: string; workspaceId: string },
): Promise<void> {
  const watches = await listWatches(app, {
    threadId: input.threadId,
  });
  const pending = watches.filter(
    (watch) =>
      watch.switchesWorkspace && watch.identifier !== input.workspaceId,
  );
  await mapBounded(pending, (watch) =>
    cancelWatch(app, { threadId: input.threadId, id: watch.id }),
  );
}

export async function stopPendingSwitch(
  app: Pick<BaseContext, "config" | "state">,
  input: { threadId: string; id: string },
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

export async function recordWorkspaceSwitch(
  app: Pick<BaseContext, "sql">,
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

export type SnapshotReadyEvent = {
  inputId: string;
  watchId: string;
  facts: EventTaskFacts;
};

export async function switchOnSnapshotReady(
  app: PendingSwitchApp,
  input: {
    threadId: string;
    events: readonly SnapshotReadyEvent[];
    switchSandbox: SwitchSandbox;
    signal?: AbortSignal | undefined;
  },
): Promise<Map<string, EventTaskFacts>> {
  const switched = new Map<string, EventTaskFacts>();
  const latest = await latestRequestWatchId(app, input.threadId);
  /* oxlint-disable no-await-in-loop -- Switches run in order, so the last Event's Workspace wins. */
  for (const event of input.events) {
    const watch = await getWatch(app, { id: event.watchId });
    if (!watch?.switchesWorkspace) continue;
    if (watch.threadId !== input.threadId) continue;
    switched.set(event.inputId, {
      ...event.facts,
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
    threadId: string;
    switchSandbox: SwitchSandbox;
    signal?: AbortSignal | undefined;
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
    input.signal?.throwIfAborted();
    if (isWorkspaceSnapshotNotReadyError(error)) {
      await watchPendingSwitch(app, {
        threadId: input.threadId,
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
