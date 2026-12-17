import { posix } from "node:path";
import {
  PluginToolInputError,
  type ToolRegistrationHookContext,
} from "@sentry/junior-plugin-api";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import pLimit from "p-limit";

const PUBLISH_CONCURRENCY = 4;

interface ImageTarget {
  path: string;
  start: number;
}

function sandboxImageTargets(text: string): ImageTarget[] {
  if (!text.includes("![")) return [];
  const targets: ImageTarget[] = [];
  const visit = (node: Nodes) => {
    if (node.type === "image" && node.url.startsWith("/")) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      const source = text.slice(start, end);
      const at = [`(${node.url}`, `(<${node.url}`]
        .map((opener) => source.indexOf(opener))
        .find((index) => index >= 0);
      if (at === undefined) return;
      const offset = source[at + 1] === "<" ? 2 : 1;
      targets.push({ path: node.url, start: start + at + offset });
    } else if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(
    fromMarkdown(text, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    }),
  );
  return targets;
}

function mapStrings(
  value: unknown,
  replace: (text: string) => string,
): unknown {
  if (typeof value === "string") return replace(value);
  if (Array.isArray(value))
    return value.map((item) => mapStrings(item, replace));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        mapStrings(item, replace),
      ]),
    );
  }
  return value;
}

async function readImage(
  ctx: ToolRegistrationHookContext,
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
      `No sandbox file at ${path}, so the image cannot be embedded. Check the path, create the image first, or use a full https URL.`,
    );
  }
  return bytes;
}

export async function publishSandboxImages(
  ctx: ToolRegistrationHookContext,
  value: unknown,
): Promise<unknown> {
  const targets = new Map<string, ImageTarget[]>();
  mapStrings(value, (text) => {
    const found = sandboxImageTargets(text);
    if (found.length > 0) targets.set(text, found);
    return text;
  });
  const paths = [
    ...new Set([...targets.values()].flat().map(({ path }) => path)),
  ];
  if (paths.length === 0) return value;
  const { publicImages } = ctx;
  if (!publicImages) {
    throw new PluginToolInputError(
      "This install cannot publish public images, so GitHub text cannot embed a sandbox image. Use a public image URL instead.",
    );
  }
  const limit = pLimit(PUBLISH_CONCURRENCY);
  const images = await limit.map(paths, (path) => readImage(ctx, path));
  const urls = new Map<string, string>();
  const published = await limit.map(paths, async (path, index) => {
    try {
      const { url } = await publicImages.publishImage({ body: images[index]! });
      urls.set(path, url);
      return undefined;
    } catch (error) {
      return { error };
    }
  });
  const failed = published.find((result) => result !== undefined);
  if (failed) {
    await limit.map([...urls.values()], (url) =>
      publicImages.unpublishImage(url).catch(() => undefined),
    );
    throw failed.error;
  }
  return mapStrings(value, (text) => {
    let result = "";
    let cursor = 0;
    for (const { path, start } of targets.get(text) ?? []) {
      result += text.slice(cursor, start) + urls.get(path)!;
      cursor = start + path.length;
    }
    return result + text.slice(cursor);
  });
}
