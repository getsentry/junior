import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { watchResultSchema, type WatchResult } from "@sentry/junior-plugin-api";
import { ensureWorkspaceSnapshotBuild } from "@/chat/sandbox/snapshot/job-runner";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import {
  cancelOtherPendingSwitches,
  recordWorkspaceSwitch,
  stopPendingSwitch,
  watchPendingSwitch,
} from "../pending-switch";
import { getWorkspaceByName } from "../store";
import { workspaceSchema, workspaceView } from "../tool-support";

/** Return building status and any already-created snapshot subscription. */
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

/** Static definition of `switchWorkspace`. */
export const switchWorkspaceToolDefinition = zodToolDefinition({
  executionMode: "sequential",
  exposure: "modelOnly",
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  description:
    "Replace the current sandbox with a named repository Workspace. Files in the old sandbox do not carry over. Returns ready after the switch, or building with a temporary subscription when the snapshot is still being prepared. A building switch happens when the snapshot is ready, unless a later call names another Workspace. Make it the only tool call in its message.",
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

/** Build `switchWorkspace` for the Run's Conversation and Workspace switcher. */
export function createSwitchWorkspaceTool(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "queue"
    | "sandboxProvider"
    | "sql"
    | "state"
  >,
  context: {
    conversationId: string;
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

      const conversationId = context.conversationId.trim();
      if (conversationId) {
        await cancelOtherPendingSwitches(app, {
          conversationId,
          workspaceId: workspace.id,
        });
      }
      const subscription = conversationId
        ? await watchPendingSwitch(app, { conversationId, workspace })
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
        if (!keepWatch && subscription && conversationId) {
          await stopPendingSwitch(app, {
            conversationId,
            id: subscription.id,
          });
        }
      }
    },
  });
}
