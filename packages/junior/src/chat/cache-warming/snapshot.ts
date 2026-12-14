import { createHash } from "node:crypto";
import { promisify } from "node:util";
import {
  constants as zlibConstants,
  zstdCompress as zstdCompressCallback,
  zstdDecompress as zstdDecompressCallback,
} from "node:zlib";
import type {
  Context,
  ImageContent,
  Message,
  TextContent,
} from "@earendil-works/pi-ai/compat";
import { mapBounded } from "@/fan-out";
import { setStateValues } from "@/chat/state/adapter";
import { KEY_PREFIX, type ConnectedState } from "./request";

const zstdCompress = promisify(zstdCompressCallback);
const zstdDecompress = promisify(zstdDecompressCallback);
const SNAPSHOT_ZSTD_PARAMS = {
  params: { [zlibConstants.ZSTD_c_compressionLevel]: 1 },
};
const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const MAX_SNAPSHOT_IMAGE_BYTES = 32 * 1024 * 1024;

const IMAGE_REF_PREFIX = "sha256:";
const imageKey = (conversationId: string, sha256: string) =>
  `${KEY_PREFIX}:image:${conversationId}:${sha256}`;

export interface SnapshotSize {
  bytes: number;
  imageCount: number;
  imageBytes: number;
}

function imageParts(message: Message): ImageContent[] {
  if (message.role === "assistant" || typeof message.content === "string") {
    return [];
  }
  const images: ImageContent[] = [];
  for (const part of message.content) {
    if (part.type === "image") images.push(part);
  }
  return images;
}

function snapshotContext(
  context: Context,
  toRef: (part: TextContent | ImageContent) => TextContent | ImageContent,
) {
  return {
    ...(context.systemPrompt !== undefined
      ? { systemPrompt: context.systemPrompt }
      : undefined),
    messages: context.messages.map((message) =>
      message.role === "assistant" || typeof message.content === "string"
        ? message
        : { ...message, content: message.content.map(toRef) },
    ),
    ...(context.tools
      ? {
          tools: context.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            ...(tool.constrainedSampling !== undefined
              ? { constrainedSampling: tool.constrainedSampling }
              : undefined),
          })),
        }
      : undefined),
  };
}

export type SnapshotSkipReason = "snapshot_too_large" | "images_too_large";

export async function saveSnapshot(
  state: ConnectedState,
  conversationId: string,
  key: string,
  context: Context,
  ttlMs: number,
): Promise<SnapshotSize & { skipReason?: SnapshotSkipReason }> {
  const images = new Map<string, string>();
  const toRef = (part: TextContent | ImageContent) => {
    if (part.type !== "image") return part;
    const sha256 = createHash("sha256").update(part.data).digest("hex");
    images.set(sha256, part.data);
    return { ...part, data: `${IMAGE_REF_PREFIX}${sha256}` };
  };
  const snapshot = (
    await zstdCompress(
      JSON.stringify(snapshotContext(context, toRef)),
      SNAPSHOT_ZSTD_PARAMS,
    )
  ).toString("base64");
  const size: SnapshotSize = {
    bytes: snapshot.length,
    imageCount: images.size,
    imageBytes: [...images.values()].reduce(
      (sum, data) => sum + data.length,
      0,
    ),
  };
  if (size.bytes > MAX_SNAPSHOT_BYTES) {
    return { ...size, skipReason: "snapshot_too_large" };
  }
  if (size.imageBytes > MAX_SNAPSHOT_IMAGE_BYTES) {
    return { ...size, skipReason: "images_too_large" };
  }
  await state.set(key, snapshot, ttlMs);
  await setStateValues(
    state,
    [...images].map(([sha256, data]) => ({
      key: imageKey(conversationId, sha256),
      value: data,
    })),
    ttlMs,
  );
  return size;
}

export async function loadSnapshot(
  state: ConnectedState,
  conversationId: string,
  key: string,
): Promise<Context | "stopped" | "image_missing"> {
  const snapshot = await state.get<string>(key);
  if (!snapshot) {
    return "stopped";
  }
  const context = JSON.parse(
    (await zstdDecompress(Buffer.from(snapshot, "base64"))).toString("utf8"),
  ) as Context;
  const parts = context.messages
    .flatMap(imageParts)
    .filter((part) => part.data.startsWith(IMAGE_REF_PREFIX));
  const images = await mapBounded(parts, (part) =>
    state.get<string>(
      imageKey(conversationId, part.data.slice(IMAGE_REF_PREFIX.length)),
    ),
  );
  for (const [index, part] of parts.entries()) {
    const data = images[index];
    if (data === null || data === undefined) {
      return "image_missing";
    }
    part.data = data;
  }
  return context;
}
