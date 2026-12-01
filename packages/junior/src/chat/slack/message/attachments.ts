import * as z from "zod";
import { renderBlockText } from "@/chat/slack/message/blocks";
import type { SlackFileRef } from "@/chat/slack/channel";

const MAX_ATTACHMENTS = 10;
const MAX_FIELDS_PER_ATTACHMENT = 20;
const MAX_FIELD_CHARS = 1000;
const MAX_ATTACHMENT_TEXT_CHARS = 4000;

function toStr(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function toNum(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function toFileRef(raw: unknown): SlackFileRef | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const id = toStr(obj["id"]);
  if (!id) return undefined;
  return {
    id,
    name: toStr(obj["name"]),
    mimetype: toStr(obj["mimetype"]),
    size: toNum(obj["size"]),
    url_private: toStr(obj["url_private"]),
    url_private_download: toStr(obj["url_private_download"]),
  };
}

/**
 * Extract files nested inside legacy Slack `attachments` payloads.
 *
 * Forwarded/shared messages carry their original files under
 * `attachments[].files` instead of the top-level `files` array, so
 * callers that only read `message.files` silently drop them.
 */
export function extractAttachmentFiles(input: unknown): SlackFileRef[] {
  const files: SlackFileRef[] = [];
  const seen = new Set<string>();

  for (const attachment of getAttachmentPayload(input)) {
    if (!attachment || typeof attachment !== "object") continue;
    const rawFiles = (attachment as Record<string, unknown>)["files"];
    if (!Array.isArray(rawFiles)) continue;
    for (const rawFile of rawFiles) {
      const fileRef = toFileRef(rawFile);
      if (!fileRef?.id || seen.has(fileRef.id)) continue;
      seen.add(fileRef.id);
      files.push(fileRef);
    }
  }

  return files;
}

function getAttachmentPayload(input: unknown): unknown[] {
  if (Array.isArray(input)) return input;
  if (!input || typeof input !== "object") return [];
  const attachments = (input as Record<string, unknown>)["attachments"];
  return Array.isArray(attachments) ? attachments : [];
}

function renderField(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const title = toStr(obj["title"]);
  const value = toStr(obj["value"])?.slice(0, MAX_FIELD_CHARS);
  if (title && value) return `${title}: ${value}`;
  return title || value;
}

function normalizeAttachmentText(value: string): string {
  // Slack unfurl attachments often collapse intentional line breaks. Restore
  // the common shapes so durable transcripts keep readable multi-line lists:
  // - paragraph breaks before a list ("out.  - item")
  // - single spaces between markdown-ish list items ("- **a:** x - **b:** y")
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/ {2,}(?=[-*+]\s|\d+\.\s)/g, "\n")
    .replace(/(?<=\S) (?=[-*+] \*\*[^*\n]+\*\*)/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function renderAttachment(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const obj = raw as Record<string, unknown>;
  const parts: string[] = [];
  const seen = new Set<string>();

  const fallback = toStr(obj["fallback"]);
  const pretext = toStr(obj["pretext"]);
  const authorName = toStr(obj["author_name"]);
  const title = toStr(obj["title"]);
  const titleLink = toStr(obj["title_link"]);
  const text = toStr(obj["text"]);
  const footer = toStr(obj["footer"]);
  const fields = Array.isArray(obj["fields"]) ? obj["fields"] : [];
  const blockText = renderBlockText(obj["blocks"]);

  const add = (value: string | undefined) => {
    if (!value) return;
    const normalized = normalizeAttachmentText(value);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    parts.push(normalized);
  };

  const hasRichContent = pretext || title || text || blockText;
  if (!hasRichContent) {
    add(fallback);
  }
  add(pretext);
  add(authorName);
  if (title && titleLink) {
    add(`${title} (${titleLink})`);
    seen.add(normalizeAttachmentText(title));
  } else {
    add(title);
  }
  add(text);

  for (const field of fields.slice(0, MAX_FIELDS_PER_ATTACHMENT)) {
    add(renderField(field));
  }

  add(blockText);
  add(footer);

  // Keep multi-line bodies readable. Compact single-line attachments still
  // collapse cleanly onto one line via the final trim.
  return parts.join("\n");
}

function renderAttachmentLines(attachments: readonly unknown[]): string {
  const rendered = attachments
    .map(renderAttachment)
    .filter((line) => line.length > 0)
    .map((line) => `[attachment] ${line}`)
    .join("\n");

  return rendered.slice(0, MAX_ATTACHMENT_TEXT_CHARS);
}

/** Render legacy attachment fields so attachment-only messages still carry context. */
export function renderAttachmentText(input: unknown): string {
  return renderAttachmentLines(
    getAttachmentPayload(input).slice(0, MAX_ATTACHMENTS),
  );
}

// Slack sets these fields when it builds an attachment from a link or a
// shared message in a person's text. An app's own attachments, such as an
// alert, have none of them.
const linkPreviewFieldsSchema = z.looseObject({
  from_url: z.unknown().optional(),
  original_url: z.unknown().optional(),
  app_unfurl_url: z.unknown().optional(),
  is_app_unfurl: z.unknown().optional(),
  is_msg_unfurl: z.unknown().optional(),
  is_share: z.unknown().optional(),
});

function isLinkPreview(raw: unknown): boolean {
  const fields = linkPreviewFieldsSchema.safeParse(raw).data;
  if (!fields) return false;
  return (
    [fields.from_url, fields.original_url, fields.app_unfurl_url].some(
      (url) => toStr(url) !== undefined,
    ) ||
    [fields.is_app_unfurl, fields.is_msg_unfurl, fields.is_share].includes(true)
  );
}

/**
 * Render the attachments that the author posted apart from the link
 * previews that Slack added, so the previews can leave the author's block.
 */
export function renderAttachmentTextBySource(input: unknown): {
  authoredText: string;
  linkPreviewText: string;
} {
  const attachments = getAttachmentPayload(input).slice(0, MAX_ATTACHMENTS);
  return {
    authoredText: renderAttachmentLines(
      attachments.filter((attachment) => !isLinkPreview(attachment)),
    ),
    linkPreviewText: renderAttachmentLines(attachments.filter(isLinkPreview)),
  };
}
