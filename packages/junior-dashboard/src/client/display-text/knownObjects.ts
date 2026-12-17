import {
  annotationCard,
  type ThreadDetailReport,
  type OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";

import { markdownFences, parseMarkdownBlocks } from "./codeBlocks";
import { slackLinksToMarkdown } from "./links";

export type KnownObjects = ReadonlyMap<string, OwnedObjectAnnotation>;

export function objectUrlKey(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    return parsed.href;
  } catch {
    return undefined;
  }
}

export function knownObjectsFromAnnotations(
  annotations: ThreadDetailReport["annotations"],
): KnownObjects {
  const objects = new Map<string, OwnedObjectAnnotation>();
  for (const annotation of annotations ?? []) {
    const key = annotation.url ? objectUrlKey(annotation.url) : undefined;
    if (key && !objects.has(key)) objects.set(key, annotationCard(annotation));
  }
  return objects;
}

function standaloneUrl(paragraph: string): string | undefined {
  const text = paragraph.trimEnd();
  const unindented = text.replace(/^ +/, "");
  if (text.length - unindented.length > 3) return undefined;
  let url = unindented.startsWith("<") ? unindented.slice(1) : unindented;
  if (url.endsWith(">")) url = url.slice(0, -1);
  const scheme = ["https://", "http://"].find((prefix) =>
    url.startsWith(prefix),
  );
  return scheme && url.length > scheme.length && !/[\s<>]/.test(url)
    ? url
    : undefined;
}

export function textHasStandaloneUrl(text: string, url: string): boolean {
  const key = objectUrlKey(url);
  return (
    key !== undefined &&
    parseMarkdownBlocks(text).some(
      (block) =>
        !block.fenced &&
        block.language === "markdown" &&
        standaloneUrlKeys(block.code).includes(key),
    )
  );
}

export function splitStandaloneUrls(text: string): {
  prose: string;
  urls: string[];
} {
  const urls: string[] = [];
  const shown = new Set<string>();
  const parts: string[] = [];
  const keepProse = (prose: string) => {
    const kept = prose.split(/\n[ \t]*\n/).filter((paragraph) => {
      const bare = standaloneUrl(
        slackLinksToMarkdown(paragraph).replace(/^\n+/, ""),
      );
      const key = bare && (objectUrlKey(bare) ?? bare);
      if (key && !shown.has(key)) {
        shown.add(key);
        urls.push(bare);
      }
      return !bare && paragraph.trim();
    });
    if (kept.length > 0) parts.push(kept.join("\n\n").trim());
  };
  let cursor = 0;
  for (const { end, start } of markdownFences(text)) {
    keepProse(text.slice(cursor, start));
    parts.push(text.slice(start, end));
    cursor = end;
  }
  keepProse(text.slice(cursor));
  return { prose: parts.join("\n\n"), urls };
}

export function withoutStandaloneUrl(text: string, url: string): string {
  const key = objectUrlKey(url);
  if (!key) return text;
  const dropUrl = (prose: string) =>
    prose
      .split(/\n[ \t]*\n/)
      .filter((paragraph) => {
        const bare = standaloneUrl(
          slackLinksToMarkdown(paragraph).replace(/^\n+/, ""),
        );
        return !bare || objectUrlKey(bare) !== key;
      })
      .join("\n\n")
      .trim();
  const parts: string[] = [];
  let cursor = 0;
  for (const { end, start } of markdownFences(text)) {
    parts.push(dropUrl(text.slice(cursor, start)), text.slice(start, end));
    cursor = end;
  }
  parts.push(dropUrl(text.slice(cursor)));
  return parts.filter(Boolean).join("\n\n");
}

export function standaloneUrlKeys(markdown: string): string[] {
  return slackLinksToMarkdown(markdown)
    .split(/\n[ \t]*\n/)
    .flatMap((paragraph) => {
      const bare = standaloneUrl(paragraph.replace(/^\n+/, ""));
      return (bare && objectUrlKey(bare)) || [];
    });
}
