import {
  definePluginTool,
  PluginToolInputError,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GoogleToolContext } from "../google-api";
import { GOOGLE_PLUGIN_ROUTE_PREFIX } from "../route-html";

const outputSchema = pluginToolOutputSchema.extend({
  target: z.literal("getGoogleDrivePickLink"),
  url: z.string(),
});

/**
 * Link to the Drive Picker page for this Thread.
 *
 * The link carries only the Thread id. The page checks that the signed-in
 * person can add messages and names the Thread before the pick, so the link
 * grants nothing by itself.
 */
export const getGoogleDrivePickLinkTool = definePluginTool({
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  },
  description:
    "Return a link that the requester opens in a browser to pick one file from their own Google Drive, such as a Meet recording or a file not shared with your Google account. Google checks that they can open it. The file arrives in this thread as their message with an attachment: a copy as of the pick, which does not update. Docs arrive as Markdown, Sheets as CSV of the first sheet, and Slides as PDF.",
  inputSchema: z.object({}).strict(),
  outputSchema,
  async execute(_input, _options, ctx: GoogleToolContext) {
    if (!ctx.threadId || !ctx.threadLink) {
      throw new PluginToolInputError(
        "Picking a Drive file needs a thread with a dashboard link. No change to the call can fix this.",
      );
    }
    const url = new URL(
      `${GOOGLE_PLUGIN_ROUTE_PREFIX}/pick/start`,
      new URL(ctx.threadLink.url).origin,
    );
    url.searchParams.set("thread_id", ctx.threadId);
    return { target: "getGoogleDrivePickLink" as const, url: url.toString() };
  },
});
