import type { BaseContext } from "@/base-context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { ThreadsContext } from "@/threads/context";
import { escapeTagText, renderTag } from "@sentry/junior-plugin-api";
import type { Attachment } from "chat";
import type { BotConfig } from "@/chat/config";
import type { completeText, ThreadModelCost } from "@/chat/core-model";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import {
  detectImageMediaType,
  isVisionImageMediaType,
} from "@/chat/attachments/media";
import {
  attachmentFactLines,
  buildStoredAttachmentPromptText,
  MAX_MODEL_ATTACHMENT_BYTES,
  MAX_MODEL_ATTACHMENTS,
  type ModelImageCount,
} from "@/chat/attachments/model-input";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import { getSlackFileId } from "@/chat/slack-format/file-id";
import {
  readAttachmentVisionSummary,
  recordSlackAttachment,
  storeSlackFile,
} from "@/chat/attachments/slack-records";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { logWarn } from "@/chat/logging";

export interface UserInputAttachment {
  attachmentId?: string | undefined;
  data?: Buffer;
  mediaType: string;
  filename?: string | undefined;
  promptText?: string;
}

export const MAX_EAGER_SLACK_FILE_BYTES = 25 * 1024 * 1024;
const MAX_VISION_SUMMARY_CHARS = 500;

type VisionApp = Pick<BaseContext, "config" | "sql" | "state"> &
  Pick<ThreadsContext, "stores"> &
  Pick<AttachmentsContext, "slackFileSource"> &
  GatewayProvidersContext;

type VisionBotConfig = Pick<BotConfig, "modelId" | "visionModelId">;

interface VisionContextDeps {
  attachmentStorage?: AttachmentStorage;
  bot: VisionBotConfig;
  completeText: typeof completeText;
}

export interface VisionContextService {
  resolveUserAttachments: (
    attachments: Attachment[] | undefined,
    context: ResolveUserAttachmentsContext,
  ) => Promise<UserInputAttachment[]>;
}

interface ResolveUserAttachmentsContext {
  threadId?: string;
  slackThreadId?: string;
  actorId?: string;
  channelId?: string;
  runId?: string;
  modelImages?: ModelImageCount;
}

export function hasPotentialImageAttachment(
  attachments: Attachment[] | undefined,
): boolean {
  return countPotentialImageAttachments(attachments) > 0;
}

export function countPotentialImageAttachments(
  attachments: Attachment[] | undefined,
): number {
  return (
    attachments?.filter((attachment) =>
      isVisionImageMediaType(attachment.mimeType ?? ""),
    ).length ?? 0
  );
}

export function isVisionEnabled(
  bot: Pick<BotConfig, "visionModelId">,
): boolean {
  return Boolean(bot.visionModelId);
}

export function agentModelAcceptsImages(
  bot: Pick<BotConfig, "modelId">,
): boolean {
  return resolveGatewayModel(bot.modelId).input.includes("image");
}

export function canReadImages(bot: VisionBotConfig): boolean {
  return isVisionEnabled(bot) || agentModelAcceptsImages(bot);
}

class ImageAttachmentProcessingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageAttachmentProcessingError";
  }
}

function buildImageAttachmentPromptText(args: {
  attachmentId?: string | undefined;
  filename?: string | undefined;
  mediaType: string;
  summary: string;
}): string {
  return renderTag("image-attachment", {}, [
    ...attachmentFactLines(args),
    ...(args.attachmentId
      ? [
          `attachment_id: ${args.attachmentId}`,
          "Use loadAttachment with this id when the task needs the original file.",
        ]
      : []),
    renderTag("summary", {}, [escapeTagText(args.summary)]),
  ]);
}

function buildImageAttachmentFailurePromptText(args: {
  attachmentId?: string | undefined;
  filename?: string | undefined;
  mediaType: string;
  message: string;
}): string {
  return renderTag("image-attachment", {}, [
    ...attachmentFactLines(args),
    ...(args.attachmentId
      ? [
          `attachment_id: ${args.attachmentId}`,
          "Use loadAttachment with this id to access the original file.",
        ]
      : []),
    renderTag("analysis-error", {}, [escapeTagText(args.message)]),
  ]);
}

function buildAttachmentResolutionFailurePromptText(args: {
  filename?: string | undefined;
  mediaType: string;
  problem: string;
}): string {
  return renderTag("attachment", {}, [
    ...attachmentFactLines(args),
    renderTag("resolution-error", {}, [
      escapeTagText(
        `The user attached this file, but ${args.problem}. Tell the user the ` +
          "attachment could not be read; do not say no attachment was sent.",
      ),
    ]),
  ]);
}

function buildFileReferencePromptText(args: {
  attachmentId?: string | undefined;
  filename?: string | undefined;
  mediaType: string;
}): string {
  return args.attachmentId
    ? buildStoredAttachmentPromptText({
        attachmentId: args.attachmentId,
        filename: args.filename,
        mediaType: args.mediaType,
      })
    : buildAttachmentResolutionFailurePromptText({
        filename: args.filename,
        mediaType: args.mediaType,
        problem: "it could not be stored, so you cannot open it",
      });
}

function visionCost(threadId: string | undefined): ThreadModelCost {
  return threadId ? { threadId } : { owner: "none" };
}

async function summarizeImageWithVision(
  app: VisionApp,
  args: {
    completeText: typeof completeText;
    visionModelId: string | undefined;
    cost: ThreadModelCost;
    imageData: Buffer;
    mimeType: string;
    maxTokens: number;
    prompt: string;
    metadata: Record<string, string>;
  },
): Promise<string | undefined> {
  const visionModelId = args.visionModelId;
  if (!visionModelId) {
    return undefined;
  }

  const result = await args.completeText(app, {
    modelId: visionModelId,
    maxTokens: args.maxTokens,
    operation: "vision_summary",
    cost: args.cost,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: args.prompt,
          },
          {
            type: "image",
            data: args.imageData.toString("base64"),
            mimeType: args.mimeType,
          },
        ],
        timestamp: Date.now(),
      },
    ],
    metadata: {
      modelId: visionModelId,
      ...args.metadata,
    },
  });
  const summary = result.text.trim().replace(/\s+/g, " ");
  return summary || undefined;
}

function truncateVisionSummary(summary: string): string {
  return summary.slice(0, MAX_VISION_SUMMARY_CHARS);
}

function createImageAttachmentProcessingError(attachment: {
  filename?: string | undefined;
}): ImageAttachmentProcessingError {
  const label = attachment.filename ? `"${attachment.filename}"` : "this image";
  return new ImageAttachmentProcessingError(
    `Image attachment ${label} arrived, but the vision model could not read it`,
  );
}

async function resolveUserAttachmentsWithDeps(
  app: VisionApp,
  attachments: Attachment[] | undefined,
  context: ResolveUserAttachmentsContext,
  deps: Pick<VisionContextDeps, "attachmentStorage" | "bot" | "completeText">,
): Promise<UserInputAttachment[]> {
  if (!attachments || attachments.length === 0) {
    return [];
  }

  const results: UserInputAttachment[] = [];
  const modelImages = context.modelImages ?? { used: 0 };

  /* oxlint-disable no-await-in-loop -- The image cap follows attachment order. */
  for (const attachment of attachments) {
    const mediaType = attachment.mimeType ?? "application/octet-stream";
    const isImageAttachment = isVisionImageMediaType(mediaType);
    const declaredBytes =
      typeof attachment.size === "number" && Number.isFinite(attachment.size)
        ? attachment.size
        : undefined;
    if (declaredBytes !== undefined && declaredBytes > MAX_ATTACHMENT_BYTES) {
      logWarn("attachment.size_limit.refused", {
        "file.size": declaredBytes,
        "app.file.mime_type": mediaType,
      });
      results.push({
        mediaType,
        filename: attachment.name,
        promptText: buildAttachmentResolutionFailurePromptText({
          filename: attachment.name,
          mediaType,
          problem: `it is larger than the ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB file limit, so it was not downloaded and you cannot open it`,
        }),
      });
      continue;
    }

    const slackFileId = getSlackFileId(attachment);
    const url = attachment.url;
    if (
      context.threadId &&
      deps.attachmentStorage &&
      slackFileId &&
      url &&
      declaredBytes !== undefined &&
      !(attachment.data instanceof Buffer) &&
      !(isImageAttachment && declaredBytes <= MAX_MODEL_ATTACHMENT_BYTES)
    ) {
      const file = {
        bytes: declaredBytes,
        filename: attachment.name ?? "attachment",
        mimeType: mediaType,
        source: { id: slackFileId, provider: "slack" },
      };
      const attachmentId = await storeSlackFile(app, {
        threadId: context.threadId,
        file:
          !isImageAttachment && declaredBytes > MAX_EAGER_SLACK_FILE_BYTES
            ? { ...file, deferred: true }
            : { ...file, open: () => app.slackFileSource.open(url) },
        storage: deps.attachmentStorage,
      });
      results.push({
        attachmentId,
        mediaType,
        filename: attachment.name,
        promptText: attachmentId
          ? buildStoredAttachmentPromptText({
              attachmentId,
              filename: attachment.name,
              mediaType,
            })
          : buildAttachmentResolutionFailurePromptText({
              filename: attachment.name,
              mediaType,
              problem:
                "it could not be downloaded from Slack and stored, so you cannot open it",
            }),
      });
      continue;
    }

    let data: Buffer;
    try {
      if (attachment.fetchData) {
        data = await attachment.fetchData();
      } else if (attachment.data instanceof Buffer) {
        data = attachment.data;
      } else {
        continue;
      }
    } catch (error) {
      logWarn("attachment.resolution.failed", {
        "exception.message":
          error instanceof Error ? error.message : String(error),
        "app.file.mime_type": mediaType,
      });
      results.push({
        mediaType,
        filename: attachment.name,
        promptText: buildAttachmentResolutionFailurePromptText({
          filename: attachment.name,
          mediaType,
          problem: "you could not download its content from Slack",
        }),
      });
      continue;
    }

    const attachmentId =
      context.threadId && deps.attachmentStorage
        ? await storeSlackFile(app, {
            threadId: context.threadId,
            file: {
              data,
              filename: attachment.name ?? "attachment",
              mimeType: mediaType,
              ...(slackFileId
                ? { source: { id: slackFileId, provider: "slack" } }
                : undefined),
            },
            storage: deps.attachmentStorage,
          })
        : undefined;

    if (
      !isImageAttachment ||
      data.byteLength > MAX_MODEL_ATTACHMENT_BYTES ||
      modelImages.used >= MAX_MODEL_ATTACHMENTS
    ) {
      if (isImageAttachment && data.byteLength > MAX_MODEL_ATTACHMENT_BYTES) {
        logWarn("attachment.size_limit.skipped", {
          "file.size": data.byteLength,
          "app.file.mime_type": mediaType,
        });
      }
      results.push({
        attachmentId,
        mediaType,
        filename: attachment.name,
        promptText: buildFileReferencePromptText({
          attachmentId,
          filename: attachment.name,
          mediaType,
        }),
      });
      continue;
    }
    modelImages.used += 1;

    const resolvedAttachment: UserInputAttachment = {
      attachmentId,
      mediaType,
      filename: attachment.name,
    };
    const nativeImageMediaType =
      isImageAttachment && agentModelAcceptsImages(deps.bot)
        ? detectImageMediaType(data)
        : undefined;
    if (nativeImageMediaType) {
      resolvedAttachment.mediaType = nativeImageMediaType;
      resolvedAttachment.data = data;
      results.push(resolvedAttachment);
      continue;
    }

    if (isImageAttachment && isVisionEnabled(deps.bot)) {
      const storedVisionSummary = attachmentId
        ? await readAttachmentVisionSummary({
            attachmentId,
            threadId: context.threadId!,
            db: app.sql,
          })
        : undefined;
      if (storedVisionSummary) {
        resolvedAttachment.promptText = buildImageAttachmentPromptText({
          attachmentId,
          filename: attachment.name,
          mediaType,
          summary: storedVisionSummary,
        });
        results.push(resolvedAttachment);
        continue;
      }

      try {
        const summary = await summarizeImageWithVision(app, {
          completeText: deps.completeText,
          visionModelId: deps.bot.visionModelId,
          cost: visionCost(context.threadId),
          imageData: data,
          mimeType: mediaType,
          maxTokens: 220,
          prompt: [
            "Describe this image with concise facts that help answer the user's request.",
            "Include visible text, UI state, charts, diagrams, errors, and names.",
            "Do not guess.",
            "Return plain text only.",
          ].join(" "),
          metadata: {
            threadId: context.threadId ?? "",
            slackThreadId: context.slackThreadId ?? "",
            channelId: context.channelId ?? "",
            actorId: context.actorId ?? "",
            runId: context.runId ?? "",
            filename: attachment.name ?? "",
          },
        });
        if (!summary) {
          throw createImageAttachmentProcessingError({
            filename: attachment.name,
          });
        }
        const truncatedSummary = truncateVisionSummary(summary);
        resolvedAttachment.promptText = buildImageAttachmentPromptText({
          attachmentId,
          filename: attachment.name,
          mediaType,
          summary: truncatedSummary,
        });
        if (attachmentId) {
          await recordSlackAttachment({
            attachmentId,
            threadId: context.threadId!,
            db: app.sql,
            visionSummary: truncatedSummary,
          });
        }
      } catch (error) {
        const attachmentError =
          error instanceof ImageAttachmentProcessingError
            ? error
            : createImageAttachmentProcessingError({
                filename: attachment.name,
              });
        logWarn("image.attachment.processing.failed", {
          "exception.message":
            error instanceof Error ? error.message : String(error),
          "app.file.mime_type": mediaType,
          ...(attachment.name ? { "file.name": attachment.name } : undefined),
        });
        resolvedAttachment.promptText = buildImageAttachmentFailurePromptText({
          attachmentId,
          filename: attachment.name,
          mediaType,
          message: attachmentError.message,
        });
      }
      results.push(resolvedAttachment);
      continue;
    }

    if (attachmentId) {
      resolvedAttachment.promptText = buildStoredAttachmentPromptText({
        attachmentId,
        filename: attachment.name,
        mediaType,
      });
    } else {
      resolvedAttachment.data = data;
    }
    results.push(resolvedAttachment);
  }
  /* oxlint-enable no-await-in-loop */

  return results;
}

export function createVisionContextService(
  app: VisionApp,
  deps: VisionContextDeps,
): VisionContextService {
  return {
    resolveUserAttachments: async (attachments, context) =>
      await resolveUserAttachmentsWithDeps(app, attachments, context, deps),
  };
}
