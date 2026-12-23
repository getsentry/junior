import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import * as profile from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { loadSnapshotsForProfile } from "@/chat/sandbox/snapshot/store";
import type { Workspace } from "@/chat/sandbox/workspaces/types";
import {
  sendNextWorkspaceSnapshotJob,
  sendWorkspaceSnapshotJob,
} from "./job-queue";

export async function ensureWorkspaceSnapshotBuild(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
  input: {
    workspace: Workspace;
    sendAgain?: boolean;
  },
): Promise<"ready" | "building"> {
  const value = profile.create(app, SANDBOX_RUNTIME, input.workspace);
  if (!value) {
    throw new Error(
      `Workspace ${input.workspace.name} has no snapshot profile`,
    );
  }
  const current = await loadSnapshotsForProfile(
    app.sql.db(),
    input.workspace.id,
    value.hash,
  );
  if (current.ready) return "ready";
  const message = {
    workspaceId: input.workspace.id,
    profileHash: value.hash,
  };
  if (input.sendAgain || current.build) {
    await sendNextWorkspaceSnapshotJob(app, message);
  } else {
    await sendWorkspaceSnapshotJob(app, message);
  }

  return "building";
}
