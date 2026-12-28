import type { ObjectCardsContext } from "@/chat/object-cards/context";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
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
} from "@/chat/tool-runtime/send-files";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolState } from "@/chat/tool-runtime/types";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { ANNOTATION_SUBJECT_KINDS } from "@/threads/annotations";
import { CORE_ANNOTATION_PLUGIN } from "@/chat/object-cards/annotation-subject";
import { saveObjectAnnotations } from "@/threads/annotation-results";

/** @runBuilt showHtmlPage */
export function createShowHtmlPageTool(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  state: ToolState,
  attachments: FileAttachments,
  uploadWithoutDashboard: FileDelivery | undefined,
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
      "Show one finished, self-contained HTML page, such as a chart, diagram, comparison, or mockup, in this conversation, above your reply. The dashboard renders it in a sandboxed frame with no network access, so inline all CSS, scripts, and images. Slack shows a link to it. Do not restate the page in your reply. Returns the page's attachment reference.",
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
    execute: async ({ title, html }, options) => {
      const data = Buffer.from(html, "utf8");
      if (data.byteLength > HTML_PAGE_MAX_BYTES) {
        throw new ToolInputError(
          `The page is ${data.byteLength} bytes, over the 2 MB limit. Make it smaller, for example with less inline data, and call again.`,
          { reason: "html_page_too_large" },
        );
      }
      const filename = htmlPageFilename(title);
      const url = getDashboardThreadLink(app, attachments.threadId);
      const result = await deliverFiles(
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
        { attachments, delivery: url ? undefined : uploadWithoutDashboard },
      );
      const page = result.attachment_refs[0];
      if (!url || !page) return result;
      const objectCards = await saveObjectAnnotations(
        app,
        attachments.threadId,
        CORE_ANNOTATION_PLUGIN,
        [
          {
            action: "created",
            key: `html-page:${page.id}`,
            kind: "object",
            objectType: "web_page",
            subject: { id: page.id, kind: ANNOTATION_SUBJECT_KINDS.htmlPage },
            title,
            url,
          },
        ],
      );
      return { ...result, objectCards };
    },
  });
}
