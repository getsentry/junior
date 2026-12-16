import {
  type ObjectLinkContext,
  objectSummary,
} from "@sentry/junior-plugin-api";
import { type DefaultTreeAdapterMap, parseFragment } from "parse5";
import * as z from "zod";
import { type FileReference, resourceKeyHeaders } from "../drive/files";
import { googleApiRequest } from "../google-api";

type Node = DefaultTreeAdapterMap["node"];

const BREAKS = new Set(["br", "div", "li", "p", "tr", "h1", "h2", "h3"]);
const HIDDEN = new Set(["script", "style", "template"]);

export function htmlSummary(html: string | undefined): string | undefined {
  if (!html) return undefined;
  const parts: string[] = [];
  const visit = (node: Node) => {
    if (node.nodeName === "#text" && "value" in node) parts.push(node.value);
    if (HIDDEN.has(node.nodeName)) return;
    if ("childNodes" in node) for (const child of node.childNodes) visit(child);
    if (BREAKS.has(node.nodeName)) parts.push(" ");
  };
  visit(parseFragment(html));
  return objectSummary(parts.join(""));
}

const paragraphsSchema = z.object({
  body: z
    .object({
      content: z
        .array(
          z.object({
            paragraph: z
              .object({
                elements: z
                  .array(
                    z.object({
                      textRun: z.object({ content: z.string() }).optional(),
                    }),
                  )
                  .default([]),
                paragraphStyle: z
                  .object({ namedStyleType: z.string().optional() })
                  .optional(),
              })
              .optional(),
          }),
        )
        .default([]),
    })
    .optional(),
});

const BODY_STYLES = new Set([undefined, "NORMAL_TEXT"]);

export async function docSummary(
  ctx: ObjectLinkContext,
  file: FileReference,
): Promise<string | undefined> {
  const response = await googleApiRequest(ctx, {
    headers: resourceKeyHeaders(file),
    operation: "google.docs.document.get",
    path: `/v1/documents/${file.fileId}`,
    query: {
      fields:
        "body.content(paragraph(elements(textRun(content)),paragraphStyle(namedStyleType)))",
    },
  }).catch((error: unknown) => {
    ctx.log.warn("Google Doc summary read failed", { error: String(error) });
    return undefined;
  });
  if (response?.status !== 200) return undefined;
  const parsed = paragraphsSchema.safeParse(response.body);
  for (const { paragraph } of parsed.data?.body?.content ?? []) {
    if (!paragraph) continue;
    if (!BODY_STYLES.has(paragraph.paragraphStyle?.namedStyleType)) continue;
    const text = objectSummary(
      paragraph.elements
        .map((element) => element.textRun?.content ?? "")
        .join(""),
    );
    if (text) return text;
  }
  return undefined;
}
