import type { AppContext } from "@/app/context-types";
import { createShowHtmlPageTool } from "@/chat/html-pages/tools/show";
import { runBestEffort } from "@/chat/logging";
import { readSandboxFileUpload } from "@/chat/sandbox/file-uploads";
import { recordPreviewOrigin } from "@/chat/sandbox/preview-origins";
import { resolveChannelCapabilities } from "@/chat/slack-format/channel-capabilities";
import { slackAttachmentSourceReader } from "@/chat/slack/attachments";
import { slackFileDelivery } from "@/chat/slack/tool-support/file-delivery";
import {
  toolAttachmentStore,
  type ToolAttachments,
} from "@/chat/tool-runtime/attachments";
import {
  runBuiltTool,
  toolTable,
  type ToolRun,
} from "@/chat/tool-tables/table";
import { createLoadAttachmentTool } from "@/chat/tools/load-attachment";
import { createPublishImageTool } from "@/chat/tools/publish-image";
import { createCreatePreviewTool } from "@/chat/tools/sandbox/create-preview";
import { createViewImageTool } from "@/chat/tools/sandbox/view-image";
import { createSendFilesTool } from "@/chat/tools/send-files";
import { createTranscribeAudioTool } from "@/chat/tools/transcribe-audio";
import { createUnpublishImageTool } from "@/chat/tools/unpublish-image";
import { createImageGenerateTool } from "@/chat/tools/web/image-generate";

function toolAttachments({
  context,
  slack,
}: ToolRun<AppContext>): ToolAttachments | undefined {
  const attachments = toolAttachmentStore(context);
  return attachments && slack
    ? {
        ...attachments,
        readAttachmentSource: slackAttachmentSourceReader(context.app),
      }
    : attachments;
}

export const fileTools = toolTable<AppContext>({
  createPreview: runBuiltTool(({ context }) => {
    const { app, resolveActorIdentity, workspace } = context;
    const createPreview = workspace.createPreview?.bind(workspace);
    if (!createPreview) return undefined;
    return createCreatePreviewTool(async (port) => {
      const url = await createPreview(port);
      await runBestEffort(async () => {
        const owner = (await resolveActorIdentity?.())?.user;
        if (owner)
          await recordPreviewOrigin(app, { ownerEmail: owner.email, url });
      }, "sandbox.preview_origin.record.failed");
      return url;
    });
  }),
  viewImage: runBuiltTool((run) =>
    run.context.supportsImageInput
      ? createViewImageTool(
          run.context.workspace,
          run.context.supportsImageInput,
          run.hooks.toolOverrides?.viewImage,
          toolAttachments(run),
        )
      : undefined,
  ),
  imageGenerate: runBuiltTool(
    ({ canSendFilesToActiveThread, context, hooks, modelCost }) =>
      hooks.writeGeneratedFiles
        ? createImageGenerateTool(
            context.app,
            { writeGeneratedFiles: hooks.writeGeneratedFiles },
            {
              enrichmentModelId: context.app.config.bot.fastModelId,
              modelId: context.app.config.bot.imageGenerationModelId,
              canSendFilesToActiveThread,
              modelCost,
              sandbox: context.workspace,
            },
            hooks.toolOverrides?.imageGenerate,
          )
        : undefined,
  ),
  localSendFiles: runBuiltTool(
    ({ context, options, slack }) => {
      const attachments = toolAttachmentStore(context);
      return !slack?.post && attachments
        ? createSendFilesTool(
            context.app,
            options.toolState,
            (input) => readSandboxFileUpload(context.workspace, input),
            attachments,
          )
        : undefined;
    },
    { name: "sendFiles" },
  ),
  showHtmlPage: runBuiltTool(({ context, options, slack }) => {
    const attachments = toolAttachmentStore(context);
    if (!attachments) return undefined;
    const post = slack?.post;
    return createShowHtmlPageTool(
      context.app,
      options.toolState,
      attachments,
      post && resolveChannelCapabilities(post.locationChannelId).canSendFiles
        ? slackFileDelivery(context.app, post, context.threadId, true)
        : undefined,
    );
  }),
  loadAttachment: runBuiltTool((run) => {
    const attachments = toolAttachments(run);
    return (
      attachments &&
      createLoadAttachmentTool({
        ...attachments,
        workspace: run.context.workspace,
      })
    );
  }),
  publishImage: runBuiltTool(({ context }) => {
    const attachments = toolAttachmentStore(context);
    return (
      attachments &&
      createPublishImageTool(context.app, {
        ...attachments,
        workspace: context.workspace,
      })
    );
  }),
  unpublishImage: runBuiltTool(({ context }) =>
    context.attachmentStorage
      ? createUnpublishImageTool({
          threadId: context.threadId,
          db: context.app.sql,
        })
      : undefined,
  ),
});

export const audioTools = toolTable<AppContext>({
  transcribeAudio: runBuiltTool((run) => {
    const { context, modelCost } = run;
    const attachments = toolAttachments(run);
    const createDownloadUrl = attachments?.storage.createDownloadUrl?.bind(
      attachments.storage,
    );
    return attachments && createDownloadUrl
      ? createTranscribeAudioTool(context.app, {
          ...attachments,
          modelCost,
          modelId: context.app.config.bot.transcriptionModelId,
          storage: { ...attachments.storage, createDownloadUrl },
          workspace: context.workspace,
        })
      : undefined;
  }),
});
