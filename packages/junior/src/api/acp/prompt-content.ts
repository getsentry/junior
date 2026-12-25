import * as acp from "@agentclientprotocol/sdk";
import { MAX_INPUT_ATTACHMENTS } from "@/chat/attachments/input";
import { detectImageMediaType } from "@/chat/attachments/media";
import type { PromptParams } from "./schema";

const MAX_PROMPT_TEXT_LENGTH = 32_000;
const MAX_PROMPT_IMAGE_MB = 3;

type PromptBlock = PromptParams["prompt"][number];

export type PromptImage = { data: Buffer; filename: string; mimeType: string };

function invalidPrompt(message: string): acp.RequestError {
  return acp.RequestError.invalidParams({ field: "prompt" }, message);
}

function resourceLinkText(
  block: Extract<PromptBlock, { type: "resource_link" }>,
): string {
  return [
    "Resource link:",
    `Name: ${block.name}`,
    `URI: ${block.uri}`,
    ...(block.title ? [`Title: ${block.title}`] : []),
    ...(block.description ? [`Description: ${block.description}`] : []),
    ...(block.mimeType ? [`MIME type: ${block.mimeType}`] : []),
    ...(block.size !== undefined && block.size !== null
      ? [`Size: ${block.size} bytes`]
      : []),
  ].join("\n");
}

function promptImages(prompt: readonly PromptBlock[]): PromptImage[] {
  const blocks = prompt.filter((block) => block.type === "image");
  if (blocks.length > MAX_INPUT_ATTACHMENTS) {
    throw invalidPrompt(
      `Prompt must have at most ${MAX_INPUT_ATTACHMENTS} images`,
    );
  }
  const images = blocks.map((block, index) => {
    const data = Buffer.from(block.data, "base64");
    const mimeType = detectImageMediaType(data);
    if (!mimeType) {
      throw invalidPrompt("Images must be PNG, JPEG, GIF, or WebP");
    }
    return {
      data,
      filename: `image-${index + 1}.${mimeType.slice("image/".length)}`,
      mimeType,
    };
  });
  const bytes = images.reduce((sum, { data }) => sum + data.byteLength, 0);
  if (bytes > MAX_PROMPT_IMAGE_MB * 1024 * 1024) {
    throw invalidPrompt(
      `Images must be at most ${MAX_PROMPT_IMAGE_MB} MB in total`,
    );
  }
  return images;
}

export function promptContent(prompt: readonly PromptBlock[]): {
  images: PromptImage[];
  text: string;
} {
  const images = promptImages(prompt);
  const text = prompt
    .flatMap((block) =>
      block.type === "image"
        ? []
        : block.type === "resource_link"
          ? [resourceLinkText(block)]
          : block.text.trim()
            ? [block.text]
            : [],
    )
    .join("\n");
  if (!text && images.length === 0) {
    throw invalidPrompt("Prompt must have text, a resource link, or an image");
  }
  if (text.length > MAX_PROMPT_TEXT_LENGTH) {
    throw invalidPrompt(
      `Prompt must have at most ${MAX_PROMPT_TEXT_LENGTH} characters`,
    );
  }
  return { images, text };
}
