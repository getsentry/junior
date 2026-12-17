import type { MessageAttachment } from "@sentry/junior/api/schema";
import type { BundledLanguage } from "shiki/bundle/web";

import { dashboardCodeLanguages } from "../code-languages";

export const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;

export type TextPreviewLanguage = BundledLanguage | "plain";

const EXTENSION_ALIASES: Record<string, BundledLanguage> = {
  htm: "html",
  md: "markdown",
  ndjson: "jsonl",
};

const PLAIN_EXTENSIONS = new Set([
  "conf",
  "diff",
  "env",
  "go",
  "ini",
  "log",
  "patch",
  "rb",
  "rs",
  "text",
  "toml",
  "txt",
]);

const TEXT_APPLICATION_TYPES: Record<string, TextPreviewLanguage> = {
  "application/javascript": "javascript",
  "application/json": "json",
  "application/toml": "plain",
  "application/x-ndjson": "jsonl",
  "application/x-sh": "shellscript",
  "application/x-yaml": "yaml",
  "application/xml": "xml",
  "application/yaml": "yaml",
};

const TEXT_TYPES: Record<string, TextPreviewLanguage> = {
  "text/css": "css",
  "text/csv": "csv",
  "text/html": "html",
  "text/javascript": "javascript",
  "text/markdown": "markdown",
  "text/xml": "xml",
  "text/yaml": "yaml",
};

function extensionLanguage(filename: string): TextPreviewLanguage | undefined {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return undefined;
  const extension = filename.slice(dot + 1).toLowerCase();
  if (PLAIN_EXTENSIONS.has(extension)) return "plain";
  const candidate = EXTENSION_ALIASES[extension] ?? extension;
  return Object.hasOwn(dashboardCodeLanguages, candidate)
    ? (candidate as BundledLanguage)
    : undefined;
}

function contentTypeLanguage(
  contentType: string,
): TextPreviewLanguage | undefined {
  const type = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (type in TEXT_APPLICATION_TYPES) return TEXT_APPLICATION_TYPES[type];
  if (!type.startsWith("text/")) return undefined;
  return TEXT_TYPES[type] ?? "plain";
}

export function textPreviewLanguage(
  attachment: Pick<MessageAttachment, "contentType" | "filename">,
): TextPreviewLanguage | undefined {
  return (
    extensionLanguage(attachment.filename) ??
    contentTypeLanguage(attachment.contentType)
  );
}

export function decodeTextPreview(
  bytes: Uint8Array,
  truncated: boolean,
): string | undefined {
  if (bytes.includes(0)) return undefined;
  return new TextDecoder().decode(bytes, { stream: truncated });
}
