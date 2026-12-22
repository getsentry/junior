import * as z from "zod";
import type { ImageContent } from "@earendil-works/pi-ai";
import { readAttachmentContent } from "@/chat/attachments/download";
import { detectImageMediaType } from "@/chat/attachments/media";
import { attachmentIdParam } from "@/chat/attachments/tool-params";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import {
  attachmentToolError,
  findToolAttachment,
  storeToolAttachment,
  type ToolAttachments,
} from "@/chat/tool-support/attachments";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ViewImageToolDeps } from "@/chat/tool-support/types";
import { readSandboxImage } from "@/chat/sandbox/image-files";
import {
  fitModelImage,
  MAX_IMAGE_BASE64_CHARS,
  type FittedModelImage,
} from "@/chat/images/model-fit";

const MAX_VIEW_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIEW_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const viewImageInputSchema = z
  .object({
    path: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "Path to an image file in the sandbox workspace. Pass either this or `attachment_id`.",
      ),
    attachment_id: attachmentIdParam
      .nullable()
      .optional()
      .describe(
        `${attachmentIdParam.description} Pass either this or \`path\`.`,
      ),
  })
  .strict();

function unviewableAttachment(reason: string, cause?: unknown): ToolInputError {
  return new ToolInputError(
    `${reason} Use loadAttachment to work with the file in the sandbox.`,
    { cause },
  );
}

function assertViewableSize(filename: string, bytes: number): void {
  if (bytes > MAX_VIEW_ATTACHMENT_BYTES) {
    throw unviewableAttachment(
      `${filename} has ${bytes} bytes, over the ${MAX_VIEW_ATTACHMENT_BYTES} byte limit.`,
    );
  }
}

async function viewAttachment(
  attachments: ToolAttachments | undefined,
  attachmentId: string,
): Promise<FittedModelImage> {
  if (!attachments) {
    throw new ToolInputError(
      "This conversation has no stored attachments. Pass the `path` of an image file instead.",
    );
  }
  const attachment = await findToolAttachment(attachments, attachmentId);
  const { filename } = attachment;
  assertViewableSize(filename, attachment.bytes);
  const content = await readAttachmentContent({
    attachment: await storeToolAttachment(attachments, attachment),
    storage: attachments.storage,
  });
  assertViewableSize(filename, content.bytes);
  let data: Buffer;
  try {
    data = Buffer.from(await new Response(await content.open()).arrayBuffer());
  } catch (error) {
    throw attachmentToolError(error);
  }
  const mimeType = detectImageMediaType(data);
  if (!mimeType) {
    throw unviewableAttachment(
      `${filename} is not PNG, JPEG, GIF, or WebP data.`,
    );
  }
  const image: ImageContent = {
    type: "image",
    data: data.toString("base64"),
    mimeType,
  };
  let fitted: FittedModelImage;
  try {
    fitted = await fitModelImage(image);
  } catch (error) {
    throw unviewableAttachment(`${filename} could not be scaled.`, error);
  }
  if (fitted.image.data.length > MAX_IMAGE_BASE64_CHARS) {
    throw unviewableAttachment(`${filename} could not be scaled.`);
  }
  return fitted;
}

/** @runBuilt viewImage */
export function createViewImageTool(
  sandbox: SandboxWorkspace,
  supportsImageInput: () => boolean,
  deps: ViewImageToolDeps = {},
  attachments?: ToolAttachments,
) {
  return zodTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: true,
    },
    description:
      "View an image file from the sandbox workspace, or an image attachment, when visual inspection is needed. Supports PNG, JPEG, GIF, and WebP images: files up to 5 MB, attachments up to 25 MB.",
    exposure: "direct",
    inputSchema: viewImageInputSchema,
    async execute({ path, attachment_id }) {
      if (!supportsImageInput()) {
        throw new ToolInputError(
          "viewImage is unavailable because the current model does not support image inputs. No change to the call can fix this in this Turn.",
        );
      }
      let fitted: FittedModelImage;
      if (path && !attachment_id) {
        const image = await readSandboxImage(
          path,
          deps.readFile ??
            ((targetPath) => sandbox.readFileToBuffer({ path: targetPath })),
          MAX_VIEW_IMAGE_BYTES,
        );
        fitted = await fitModelImage({
          type: "image",
          data: image.data.toString("base64"),
          mimeType: image.mimeType,
        });
      } else if (attachment_id && !path) {
        fitted = await viewAttachment(attachments, attachment_id);
      } else {
        throw new ToolInputError("Pass either `path` or `attachment_id`.");
      }
      const { scaled } = fitted;
      return {
        content: [
          ...(scaled
            ? [
                {
                  type: "text" as const,
                  text: `Scaled from ${scaled.from.join("x")} to ${scaled.to.join("x")} px to fit model image limits. Pixel coordinates refer to the scaled image.`,
                },
              ]
            : []),
          fitted.image,
        ],
      };
    },
  });
}
