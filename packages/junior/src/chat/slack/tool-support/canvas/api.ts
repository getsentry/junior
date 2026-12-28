import type { FilesInfoResponse } from "@slack/web-api";
import { logWarn } from "@/chat/logging";
import {
  downloadPrivateSlackFile,
  getFilePermalink,
  getSlackClient,
  withSlackRetries,
} from "@/chat/slack/client";
import {
  isThreadScopedChannel,
  normalizeSlackChannelId,
} from "@/chat/slack-format/ids";
import { extractCanvasId } from "@/chat/slack/canvas-references";
import { canvasBodyToMarkdown } from "@/chat/slack/tool-support/canvas/html";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  normalizeCanvasMarkdown,
  type CanvasMarkdownNormalization,
} from "@/chat/slack/tool-support/canvas/markdown";
import type { AppContext } from "@/app/context-types";

export { extractCanvasId } from "@/chat/slack/canvas-references";

export interface CanvasCreateInput {
  title: string;
  markdown: string;
  channelId?: string;
}

export interface CanvasReadResult {
  canvasId: string;
  title?: string | undefined;
  permalink?: string | undefined;
  mimetype?: string | undefined;
  filetype?: string | undefined;
  content: string;
  byteLength: number;
}

export async function createCanvas(
  app: Pick<AppContext, "config">,
  input: CanvasCreateInput,
): Promise<{ canvasId: string; permalink?: string | undefined }> {
  const client = getSlackClient(app);
  const normalizedChannelId = normalizeSlackChannelId(input.channelId);
  const channelPrefix = normalizedChannelId?.slice(0, 1) ?? "none";
  const normalizedContent = normalizeCanvasMarkdown(input.markdown);

  const result = await withSlackRetries(
    async () => {
      return client.canvases.create({
        title: input.title,
        document_content: {
          type: "markdown",
          markdown: normalizedContent.markdown,
        },
      });
    },
    3,
    {
      action: "canvases.create",
      attributes: {
        "app.slack.canvas.channel_id_prefix": channelPrefix,
        "app.slack.canvas.has_channel_id": Boolean(input.channelId),
        "app.slack.canvas.title_length": input.title.length,
        "app.slack.canvas.markdown_length": normalizedContent.markdown.length,
        "app.slack.canvas.markdown_normalized":
          normalizedContent.normalizedCount > 0,
        "app.slack.canvas.normalized_heading_count":
          normalizedContent.normalizedHeadingCount,
        "app.slack.canvas.normalized_mixed_list_count":
          normalizedContent.normalizedMixedListCount,
        "app.slack.canvas.unwrapped_blockquote_count":
          normalizedContent.unwrappedBlockquoteCount,
      },
    },
  );

  if (!result.canvas_id) {
    throw new Error("Slack canvas was created without canvas_id");
  }

  if (normalizedChannelId && isThreadScopedChannel(normalizedChannelId)) {
    await grantChannelCanvasAccess(app, result.canvas_id, normalizedChannelId);
  }

  let permalink: string | undefined;
  try {
    permalink = await getFilePermalink(app, result.canvas_id);
  } catch {}

  return {
    canvasId: result.canvas_id,
    permalink,
  };
}

async function grantChannelCanvasAccess(
  app: Pick<AppContext, "config">,
  canvasId: string,
  channelId: string,
): Promise<void> {
  const client = getSlackClient(app);
  try {
    await withSlackRetries(
      () =>
        client.canvases.access.set({
          canvas_id: canvasId,
          access_level: "write",
          channel_ids: [channelId],
        }),
      3,
      {
        action: "canvases.access.set",
        attributes: {
          "app.slack.canvas.canvas_id_prefix": canvasId.slice(0, 1),
          "app.slack.canvas.channel_id_prefix": channelId.slice(0, 1),
          "app.slack.canvas.access_level": "write",
        },
      },
    );
  } catch {
    logWarn("slack.canvas.access_set.failed", {
      "app.slack.action": "canvases.access.set",
      "app.slack.canvas.canvas_id_prefix": canvasId.slice(0, 1),
      "app.slack.canvas.channel_id_prefix": channelId.slice(0, 1),
      "app.slack.canvas.access_level": "write",
    });
  }
}

export async function writeCanvasMarkdown(
  app: Pick<AppContext, "config">,
  input: {
    canvasId: string;
    markdown: string;
  },
): Promise<CanvasMarkdownNormalization> {
  const client = getSlackClient(app);
  const normalizedContent = normalizeCanvasMarkdown(input.markdown);

  await withSlackRetries(
    () =>
      client.canvases.edit({
        canvas_id: input.canvasId,
        changes: [
          {
            operation: "replace",
            document_content: {
              type: "markdown",
              markdown: normalizedContent.markdown,
            },
          },
        ],
      }),
    3,
    {
      action: "canvases.edit",
      attributes: {
        "app.slack.canvas.canvas_id_prefix": input.canvasId.slice(0, 1),
        "app.slack.canvas.operation": "replace",
        "app.slack.canvas.markdown_length": normalizedContent.markdown.length,
        "app.slack.canvas.markdown_normalized":
          normalizedContent.normalizedCount > 0,
        "app.slack.canvas.normalized_heading_count":
          normalizedContent.normalizedHeadingCount,
        "app.slack.canvas.normalized_mixed_list_count":
          normalizedContent.normalizedMixedListCount,
        "app.slack.canvas.unwrapped_blockquote_count":
          normalizedContent.unwrappedBlockquoteCount,
      },
    },
  );

  return normalizedContent;
}

function isCanvasFile(file: NonNullable<FilesInfoResponse["file"]>): boolean {
  const filetype = file.filetype?.toLowerCase() ?? "";
  const mimetype = file.mimetype?.toLowerCase() ?? "";
  return (
    filetype === "quip" ||
    filetype === "canvas" ||
    mimetype.includes("quip") ||
    mimetype.includes("canvas")
  );
}

export async function readCanvas(
  app: Pick<AppContext, "config">,
  canvasIdOrUrl: string,
): Promise<CanvasReadResult> {
  const canvasId = extractCanvasId(canvasIdOrUrl);
  if (!canvasId) {
    throw new ToolInputError(
      "Could not parse a Slack canvas/file ID from the provided input. Provide an F-prefixed ID or a Slack canvas/docs URL.",
    );
  }

  const client = getSlackClient(app);
  const info: FilesInfoResponse = await withSlackRetries(
    () =>
      client.files.info({
        file: canvasId,
      }),
    3,
    {
      action: "files.info",
      attributes: {
        "app.slack.canvas.canvas_id_prefix": canvasId.slice(0, 1),
      },
    },
  );

  const file = info.file;
  if (!file) {
    throw new Error("Slack returned no file metadata for canvas.");
  }
  if (!isCanvasFile(file)) {
    throw new ToolInputError(
      "Slack file metadata did not describe a Canvas document. Provide the ID or URL of a Slack canvas.",
    );
  }

  const downloadUrl = file.url_private_download ?? file.url_private;
  if (!downloadUrl) {
    throw new Error(
      "Canvas has no downloadable URL; bot token may lack file access.",
    );
  }

  const buffer = await downloadPrivateSlackFile(app, downloadUrl);
  const title = file.title ?? file.name;
  return {
    canvasId,
    title,
    permalink: file.permalink,
    mimetype: file.mimetype,
    filetype: file.filetype,
    content: canvasBodyToMarkdown(buffer.toString("utf-8"), title),
    byteLength: buffer.byteLength,
  };
}
