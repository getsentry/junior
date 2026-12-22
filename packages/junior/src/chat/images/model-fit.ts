import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import { logWarn } from "@/chat/logging";
import { readImageDimensions } from "@/chat/services/image-dimensions";
import { claudeMaxImageSize } from "@/chat/services/token-estimate";

export const MAX_IMAGE_BASE64_CHARS = 5_000_000;

export interface FittedModelImage {
  image: ImageContent;
  scaled?: { from: [number, number]; to: [number, number] };
}

type SharpImage = import("sharp").Sharp;

function encodeLike(mimeType: string, image: SharpImage) {
  switch (mimeType) {
    case "image/jpeg":
      return { mimeType, image: image.jpeg({ quality: 90 }) };
    case "image/webp":
      return { mimeType, image: image.webp({ quality: 90 }) };
    default:
      return { mimeType: "image/png", image: image.png() };
  }
}

export async function fitModelImage(
  image: ImageContent,
): Promise<FittedModelImage> {
  const size = readImageDimensions(image);
  if (!size) return { image };
  const [width, height] = claudeMaxImageSize(size.width, size.height);
  const scale = width !== size.width || height !== size.height;
  if (!scale && image.data.length <= MAX_IMAGE_BASE64_CHARS) return { image };

  const { default: sharp } = await import("sharp");
  const source = Buffer.from(image.data, "base64");
  const { hasAlpha, orientation = 1 } = await sharp(source).metadata();
  const turned = orientation >= 5;
  const from: [number, number] = turned
    ? [size.height, size.width]
    : [size.width, size.height];
  let to: [number, number] = turned ? [height, width] : [width, height];
  const resized = () =>
    sharp(source).rotate().resize({ width: to[0], height: to[1], fit: "fill" });
  const encoded = encodeLike(image.mimeType, resized());
  let mimeType = encoded.mimeType;
  let data = (await encoded.image.toBuffer()).toString("base64");
  while (data.length > MAX_IMAGE_BASE64_CHARS) {
    mimeType = hasAlpha ? "image/webp" : "image/jpeg";
    const lossy = hasAlpha
      ? resized().webp({ quality: 85 })
      : resized().jpeg({ quality: 85 });
    // oxlint-disable-next-line no-await-in-loop -- Each size depends on the size of the encode before it.
    data = (await lossy.toBuffer()).toString("base64");
    if (data.length <= MAX_IMAGE_BASE64_CHARS) break;
    const factor = Math.sqrt(MAX_IMAGE_BASE64_CHARS / data.length) * 0.9;
    to = [
      Math.max(1, Math.floor(to[0] * factor)),
      Math.max(1, Math.floor(to[1] * factor)),
    ];
  }
  const scaled = to[0] !== from[0] || to[1] !== from[1];
  return {
    image: { type: "image", data, mimeType },
    ...(scaled ? { scaled: { from, to } } : undefined),
  };
}

export function createContextImageFitter(): <M extends AgentMessage>(
  messages: M[],
) => Promise<M[]> {
  const fitted = new WeakMap<ImageContent, ImageContent>();
  const fit = async (image: ImageContent): Promise<ImageContent> => {
    const known = fitted.get(image);
    if (known) return known;
    let result = image;
    try {
      result = (await fitModelImage(image)).image;
    } catch (error) {
      logWarn("image.model_fit.failed", {
        "app.file.mime_type": image.mimeType,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
    }
    fitted.set(image, result);
    return result;
  };

  return async <M extends AgentMessage>(messages: M[]) => {
    const output: M[] = [];
    for (const message of messages) {
      if (
        (message.role !== "user" && message.role !== "toolResult") ||
        typeof message.content === "string" ||
        !message.content.some((part) => part.type === "image")
      ) {
        output.push(message);
        continue;
      }
      const content: typeof message.content = [];
      for (const part of message.content) {
        // oxlint-disable-next-line no-await-in-loop -- Bound decode memory to one image.
        content.push(part.type === "image" ? await fit(part) : part);
      }
      output.push(
        content.every((part, index) => part === message.content[index])
          ? message
          : { ...message, content },
      );
    }
    return output;
  };
}
