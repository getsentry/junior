import { PluginToolInputError } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { convertMarkdown, type ConvertedMarkdown } from "./markdown";
import { requireEditableFile, type EditableFile } from "../drive/editable-file";
import {
  fileReferenceSchema,
  googleFileRequest,
  type FileReference,
} from "../drive/files";
import type { GoogleToolContext } from "../google-api";

const MAX_WRITE_CHARS = 100_000;

export const docReferenceSchema = fileReferenceSchema("Google Docs");

export const markdownContentSchema = z
  .string()
  .min(1)
  .max(MAX_WRITE_CHARS)
  .describe(
    "Markdown to write. Supports # headings, paragraphs, - and 1. lists (indent to nest), **bold**, *italic*, `code`, ``` code blocks, and [links](https://example.com). Tables and images are written as plain text.",
  );

export const docOutputFields = {
  document_id: z.string(),
  revision_id: z
    .string()
    .optional()
    .describe(
      "Revision after this edit. Pass it as revision_id to edit the Doc again without reading it first.",
    ),
  title: z.string(),
  url: z.string(),
};

export const revisionIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe(
    "revision_id from readGoogleFile, or from your last edit of this Doc. The edit is refused if someone changed the Doc after that.",
  );

export function requireRevision(
  doc: { title: string },
  current: string,
  expected: string,
): void {
  if (current !== expected) {
    throw new PluginToolInputError(
      `"${doc.title}" changed after you read it. Read it again with readGoogleFile, check that the edit still fits, and retry with the new revision_id.`,
    );
  }
}

export function docUrl(documentId: string): string {
  return `https://docs.google.com/document/d/${documentId}/edit`;
}

const docParagraphSchema = z.object({
  elements: z
    .array(z.object({ textRun: z.object({ content: z.string() }).optional() }))
    .default([]),
});

const docSchema = z.object({
  body: z.object({
    content: z.array(
      z.object({
        endIndex: z.number(),
        paragraph: docParagraphSchema.optional(),
        startIndex: z.number().optional(),
      }),
    ),
  }),
  revisionId: z.string(),
});

type DocParagraph = z.infer<typeof docParagraphSchema>;

type EditableDoc = EditableFile & { url: string };

export async function requireEditableDoc(
  ctx: GoogleToolContext,
  document: string,
): Promise<EditableDoc> {
  const file = await requireEditableFile(ctx, document, "document");
  return { ...file, url: file.webViewLink ?? docUrl(file.ref.fileId) };
}

export async function readDocBody(
  ctx: GoogleToolContext,
  ref: FileReference,
): Promise<{
  endIndex: number;
  first: DocParagraph | undefined;
  last: DocParagraph | undefined;
  revisionId: string;
}> {
  const response = await googleFileRequest(ctx, ref, {
    operation: "google.docs.document.get",
    path: `/v1/documents/${ref.fileId}`,
    query: {
      fields:
        "revisionId,body(content(endIndex,startIndex,paragraph(elements(startIndex,textRun(content)))))",
    },
  });
  const doc = docSchema.parse(response.body);
  const content = doc.body.content;
  return {
    endIndex: content.at(-1)?.endIndex ?? 1,
    first: content.find((element) => element.startIndex === 1)?.paragraph,
    last: content.at(-1)?.paragraph,
    revisionId: doc.revisionId,
  };
}

export function isEmptyParagraph(paragraph: DocParagraph | undefined): boolean {
  return (
    paragraph !== undefined &&
    paragraph.elements.every((element) => element.textRun) &&
    paragraph.elements
      .map((element) => element.textRun?.content ?? "")
      .join("") === "\n"
  );
}

export function convertDocMarkdown(markdown: string): ConvertedMarkdown {
  const converted = convertMarkdown(markdown);
  if (!converted.text.trim()) {
    throw new PluginToolInputError(
      "content has no text to write. Set content to Markdown that has text.",
    );
  }
  return converted;
}

const LINK_COLOR = {
  color: { rgbColor: { blue: 0.8, green: 0.33, red: 0.07 } },
};
const CODE_FONT = { fontFamily: "Roboto Mono" };
const RESET_TEXT_FIELDS =
  "backgroundColor,bold,fontSize,foregroundColor,italic,link,strikethrough,underline,weightedFontFamily";

export function insertMarkdownRequests(
  converted: ConvertedMarkdown,
  input: {
    index: number;
    prefix: "" | "\n";
    suffix: "" | "\n";
  },
): unknown[] {
  const base = input.index + input.prefix.length;
  const range = (start: number, end: number) => ({
    endIndex: base + end,
    startIndex: base + start,
  });
  const requests: unknown[] = [
    {
      insertText: {
        location: { index: input.index },
        text: `${input.prefix}${converted.text}${input.suffix}`,
      },
    },
  ];
  if (converted.text) {
    requests.push({
      updateTextStyle: {
        fields: RESET_TEXT_FIELDS,
        range: range(0, converted.text.length),
        textStyle: {},
      },
    });
  }
  for (const paragraph of converted.paragraphs) {
    requests.push({
      updateParagraphStyle: {
        fields: "namedStyleType",
        paragraphStyle: { namedStyleType: paragraph.style },
        range: range(paragraph.start, paragraph.end + 1),
      },
    });
  }
  for (const style of converted.textStyles) {
    const textStyle = {
      ...(style.bold && { bold: true }),
      ...(style.italic && { italic: true }),
      ...(style.code && { weightedFontFamily: CODE_FONT }),
      ...(style.link && {
        foregroundColor: LINK_COLOR,
        link: { url: style.link },
        underline: true,
      }),
    };
    requests.push({
      updateTextStyle: {
        fields: Object.keys(textStyle).join(","),
        range: range(style.start, style.end),
        textStyle,
      },
    });
  }
  requests.push({
    deleteParagraphBullets: { range: range(0, converted.text.length + 1) },
  });
  for (const list of [...converted.lists].reverse()) {
    requests.push({
      createParagraphBullets: {
        bulletPreset: list.ordered
          ? "NUMBERED_DECIMAL_ALPHA_ROMAN"
          : "BULLET_DISC_CIRCLE_SQUARE",
        range: range(list.start, list.end + 1),
      },
    });
  }
  return requests;
}

const batchUpdateReplySchema = z.object({
  writeControl: z
    .object({ requiredRevisionId: z.string().optional() })
    .optional(),
});

export function revisionAfterUpdate(body: unknown): string | undefined {
  return batchUpdateReplySchema.safeParse(body).data?.writeControl
    ?.requiredRevisionId;
}

export async function batchUpdateDoc(
  ctx: GoogleToolContext,
  doc: EditableFile,
  requests: unknown[],
  revisionId?: string,
): Promise<unknown> {
  const response = await googleFileRequest(ctx, doc.ref, {
    body: {
      requests,
      ...(revisionId && { writeControl: { requiredRevisionId: revisionId } }),
    },
    editable: doc,
    operation: "google.docs.document.batchUpdate",
    path: `/v1/documents/${doc.ref.fileId}:batchUpdate`,
  });
  return response.body;
}
