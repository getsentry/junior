import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  HTML_PAGE_MAX_BYTES,
  HTML_PAGE_TITLE_MAX_LENGTH,
  HTML_PAGES_TOOL_SOURCE,
  htmlPageFilename,
} from "@/chat/html-pages/tool-support";
import {
  deliverFiles,
  sendFilesResultSchema,
  type FileAttachments,
  type FileDelivery,
} from "@/chat/tool-support/send-files";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolState } from "@/chat/tool-support/types";
import { zodTool } from "@/chat/tool-support/zod-tool";

/** @runBuilt showHtmlPage */
export function createShowHtmlPageTool(
  app: Pick<AppContext, "stores">,
  state: ToolState,
  attachments: FileAttachments,
  delivery: FileDelivery | undefined,
) {
  return zodTool({
    exposure: "deferred",
    source: HTML_PAGES_TOOL_SOURCE,
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Show one finished, self-contained HTML page, such as a chart, diagram, comparison, or mockup, in this conversation, above your reply. The dashboard renders it in a sandboxed frame with no network access, so inline all CSS, scripts, and images. Slack gets it as an .html file. Do not restate the page in your reply. Returns the page's attachment reference.",
    executionMode: "sequential",
    inputSchema: z
      .object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(HTML_PAGE_TITLE_MAX_LENGTH)
          .describe(
            'Short title of the page, such as "Empty state options". It names the file. Up to 80 characters.',
          ),
        html: z
          .string()
          .min(1)
          .describe(
            "The complete HTML document. Up to 2 MB. After the call, later Turns see a placeholder instead of this text.",
          ),
      })
      .strict(),
    outputSchema: sendFilesResultSchema,
    execute: ({ title, html }, options) => {
      const data = Buffer.from(html, "utf8");
      if (data.byteLength > HTML_PAGE_MAX_BYTES) {
        throw new ToolInputError(
          `The page is ${data.byteLength} bytes, over the 2 MB limit. Make it smaller, for example with less inline data, and call again.`,
          { reason: "html_page_too_large" },
        );
      }
      const filename = htmlPageFilename(title);
      return deliverFiles(
        app,
        [
          {
            bytes: data.byteLength,
            data,
            filename,
            mimeType: "text/html",
            path: filename,
          },
        ],
        options,
        state,
        { attachments, delivery },
      );
    },
  });
}
