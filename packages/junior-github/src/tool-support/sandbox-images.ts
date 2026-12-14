/**
 * Sandbox images in GitHub text.
 *
 * GitHub cannot read a sandbox file, so an image whose target is a sandbox
 * path renders broken. Junior publishes each one as a public image that does
 * not expire, because GitHub shows the image for as long as the text exists,
 * and puts the public URL in the text.
 */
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
  /** Source offset of `path` in the text. */
  start: number;
}

/** Return each Markdown image in `text` whose target is a sandbox path. */
function sandboxImageTargets(text: string): ImageTarget[] {
  // Every Markdown image starts with `![`, so most strings need no parse.
  if (!text.includes("![")) return [];
  const targets: ImageTarget[] = [];
  const visit = (node: Nodes) => {
    if (node.type === "image" && node.url.startsWith("/")) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      // The target follows `(`, or `(<` when it is in angle brackets.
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

/**
 * Replace the sandbox path of each Markdown image in every string of
 * `value` with the URL of a public image of that file. A link that starts
 * with `http` stays as written.
 */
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
  // Read every image before any is published, so a bad path publishes
  // nothing.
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
    // No text links these images yet, so stop serving them.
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
