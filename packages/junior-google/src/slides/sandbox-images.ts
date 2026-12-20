import { posix } from "node:path";
import { PluginToolInputError } from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import type { GoogleToolContext } from "../google-api";

const IMAGE_REQUEST_KINDS = ["createImage", "replaceImage"] as const;
const IMAGE_SIGNATURES = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0xff, 0xd8, 0xff],
  [0x47, 0x49, 0x46, 0x38],
] as const;
const IMAGE_URL_TTL_MS = 5 * 60 * 1000;
const PUBLISH_CONCURRENCY = 4;

const imageRequestSchema = z.object({ url: z.string() }).loose();

function sandboxImage(request: Record<string, unknown>) {
  for (const kind of IMAGE_REQUEST_KINDS) {
    const body = imageRequestSchema.safeParse(request[kind]).data;
    if (body?.url.startsWith("/")) return { body, kind, path: body.url };
  }
  return undefined;
}

export function sandboxImagePaths(
  requests: Array<Record<string, unknown>>,
): string[] {
  return [
    ...new Set(
      requests.flatMap((request) => sandboxImage(request)?.path ?? []),
    ),
  ];
}

async function readImage(
  ctx: GoogleToolContext,
  path: string,
): Promise<Uint8Array> {
  if (posix.normalize(path) !== path) {
    throw new PluginToolInputError(
      `An image path must be a normalized absolute sandbox path, not ${path}.`,
    );
  }
  const bytes = await ctx.sandbox.readFile(path);
  if (!bytes) {
    throw new PluginToolInputError(
      `No sandbox file at ${path}. Check the path, or create the image first.`,
    );
  }
  const known = IMAGE_SIGNATURES.some((signature) =>
    signature.every((byte, index) => bytes[index] === byte),
  );
  if (!known) {
    throw new PluginToolInputError(
      `${path} is not a PNG, JPEG, or GIF. Convert it to PNG, or use another image.`,
    );
  }
  return bytes;
}

export async function publishSandboxImages(
  ctx: GoogleToolContext,
  requests: Array<Record<string, unknown>>,
): Promise<{
  requests: Array<Record<string, unknown>>;
  unpublish: () => Promise<void>;
}> {
  const paths = sandboxImagePaths(requests);
  if (paths.length === 0) return { requests, unpublish: async () => {} };
  const { publicImages } = ctx;
  if (!publicImages) {
    throw new PluginToolInputError(
      "This install cannot publish public images, so you cannot insert a sandbox image. Use a public image URL instead.",
    );
  }
  const limit = pLimit(PUBLISH_CONCURRENCY);
  const images = await limit.map(paths, (path) => readImage(ctx, path));
  const urls = new Map<string, string>();
  const unpublish = async () => {
    await limit.map([...urls.values()], (url) =>
      publicImages.unpublishImage(url).catch(() => undefined),
    );
  };
  const published = await limit.map(paths, async (path, index) => {
    try {
      const { url } = await publicImages.publishImage({
        body: images[index]!,
        expiresInMs: IMAGE_URL_TTL_MS,
      });
      urls.set(path, url);
      return undefined;
    } catch (error) {
      return { error };
    }
  });
  const failed = published.find((result) => result !== undefined);
  if (failed) {
    await unpublish();
    throw failed.error;
  }
  return {
    requests: requests.map((request) => {
      const image = sandboxImage(request);
      return image
        ? { [image.kind]: { ...image.body, url: urls.get(image.path) } }
        : request;
    }),
    unpublish,
  };
}

export function withoutImageSourceUrls(value: unknown): unknown {
  return strip(value, false);
}

function strip(value: unknown, inImage: boolean): unknown {
  if (Array.isArray(value)) return value.map((item) => strip(item, false));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !(inImage && key === "sourceUrl"))
      .map(([key, child]) => [key, strip(child, key === "image")]),
  );
}
