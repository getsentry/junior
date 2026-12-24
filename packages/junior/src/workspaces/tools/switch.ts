import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import * as z from "zod";
import { watchResultSchema, type WatchResult } from "@sentry/junior-plugin-api";
import { ensureWorkspaceSnapshotBuild } from "@/chat/sandbox/snapshot/ensure-build";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import {
  cancelOtherPendingSwitches,
  recordWorkspaceSwitch,
  stopPendingSwitch,
  watchPendingSwitch,
} from "@/chat/sandbox/workspaces/pending-switch";
import { getWorkspaceByName } from "@/chat/sandbox/workspaces/store";
import { workspaceSchema, workspaceView } from "../tool-support";

function buildingWorkspaceResult(input: {
  workspace: z.infer<typeof workspaceSchema>;
  subscription?: Pick<WatchResult, "id" | "events"> | null | undefined;
}) {
  return {
    workspace: input.workspace,
    status: "building" as const,
    ...(input.subscription
      ? {
          subscription: {
            id: input.subscription.id,
            events: [...input.subscription.events],
          },
        }
      : undefined),
  };
}

export const switchWorkspaceToolDefinition = zodToolDefinition({
  exposure: "modelOnly",
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  description:
    "Replace the current sandbox with a named repository Workspace. Files in the old sandbox do not carry over. Returns ready after the switch, or building with a temporary subscription when the snapshot is still being prepared. A building switch happens when the snapshot is ready, unless a later call names another Workspace.",
  inputSchema: z
    .object({
      name: z.string().trim().min(1).describe("Exact workspace name."),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    workspace: workspaceSchema,
    status: z.enum(["ready", "building"]),
    subscription: watchResultSchema
      .optional()
      .describe(
        "Present when the snapshot ready and failed events are already watched for this conversation.",
      ),
  }),
});

export function createSwitchWorkspaceTool(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
  context: {
    threadId: string;
    workspaces: NonNullable<ToolRuntimeContext["workspaces"]>;
  },
) {
  const { workspaces } = context;
  return zodTool({
    ...switchWorkspaceToolDefinition,
    async execute({ name }, options) {
      const workspace = await getWorkspaceByName(app, app.sql.db(), name);
      if (!workspace)
        throw new ToolInputError(
          `Workspace not found: ${name}. Use listWorkspaces to find its name.`,
        );

      const threadId = context.threadId.trim();
      if (threadId) {
        await cancelOtherPendingSwitches(app, {
          threadId,
          workspaceId: workspace.id,
        });
      }
      const subscription = threadId
        ? await watchPendingSwitch(app, { threadId, workspace })
        : undefined;

      let keepWatch = false;
      try {
        const status = await ensureWorkspaceSnapshotBuild(app, { workspace });
        if (status === "building") {
          keepWatch = true;
          return buildingWorkspaceResult({
            workspace: workspaceView(workspace),
            subscription,
          });
        }
        try {
          await workspaces.switch(workspace, options.signal);
        } catch (error) {
          if (!isWorkspaceSnapshotNotReadyError(error)) throw error;
          await ensureWorkspaceSnapshotBuild(app, {
            workspace,
            sendAgain: true,
          });
          keepWatch = true;
          return buildingWorkspaceResult({
            workspace: workspaceView(workspace),
            subscription,
          });
        }
        await recordWorkspaceSwitch(app, workspace);
        return {
          workspace: workspaceView(workspace),
          status: "ready" as const,
        };
      } finally {
        if (!keepWatch && subscription && threadId) {
          await stopPendingSwitch(app, {
            threadId,
            id: subscription.id,
          });
        }
      }
    },
  });
}
