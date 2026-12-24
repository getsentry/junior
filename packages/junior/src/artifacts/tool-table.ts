import { runBuiltTool, toolTable } from "@/chat/tool-tables/table";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import type { PreviewToolArgs } from "./open-preview";
import { artifactToolConfig, type ArtifactToolArgs } from "./tool-support";
import { createCreateArtifactTool } from "./tools/create-artifact";
import { createOpenArtifactPreviewTool } from "./tools/open-artifact-preview";
import { createPublishArtifactTool } from "./tools/publish-artifact";
import { createUnpublishArtifactTool } from "./tools/unpublish-artifact";

function artifactToolArgs(
  context: ToolRuntimeContext,
): ArtifactToolArgs | undefined {
  const config = artifactToolConfig(context.app);
  const { resolveActorIdentity, runActorCommand } = context;
  return config && runActorCommand
    ? {
        app: context.app,
        threadId: context.threadId,
        ...config,
        resolveUser: async () => {
          const actor = await resolveActorIdentity?.();
          return actor?.user
            ? {
                id: actor.user.id,
                name:
                  actor.user.displayName ??
                  actor.identity.displayName ??
                  actor.user.email,
              }
            : undefined;
        },
        runActorCommand,
        workspace: context.workspace,
      }
    : undefined;
}

function previewToolArgs(
  context: ToolRuntimeContext,
): PreviewToolArgs | undefined {
  const args = artifactToolArgs(context);
  const { workspace } = context;
  const createPreview = workspace.createPreview?.bind(workspace);
  const activeSandboxId = workspace.activeSandboxId?.bind(workspace);
  return args && createPreview && activeSandboxId
    ? { ...args, activeSandboxId, createPreview }
    : undefined;
}

export const artifactTools = toolTable({
  createArtifact: runBuiltTool(({ context }) => {
    const args = previewToolArgs(context);
    return args && createCreateArtifactTool(args);
  }),
  openArtifactPreview: runBuiltTool(({ context }) => {
    const args = previewToolArgs(context);
    return args && createOpenArtifactPreviewTool(args);
  }),
  publishArtifact: runBuiltTool(({ context }) => {
    const args = artifactToolArgs(context);
    const storage = context.attachmentStorage;
    return args && storage
      ? createPublishArtifactTool({ ...args, storage })
      : undefined;
  }),
  unpublishArtifact: runBuiltTool(({ context }) => {
    const args = artifactToolArgs(context);
    return args && createUnpublishArtifactTool(args);
  }),
});
