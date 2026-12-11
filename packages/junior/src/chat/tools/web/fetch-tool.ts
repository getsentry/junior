import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import {
  FETCH_TIMEOUT_MS,
  MAX_FETCH_BYTES,
  MAX_REDIRECTS,
} from "@/chat/tool-support/web/constants";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  assertPublicUrl,
  fetchTextWithRedirects,
  readResponseBytes,
  withTimeout,
  type HostnameLookup,
} from "@/chat/tool-support/web/network";
import type { ToolHooks } from "@/chat/tool-support/types";
import { extractWebFetchResponse } from "@/chat/tool-support/web/fetch-content";

function extensionForMediaType(mediaType: string): string {
  if (mediaType === "image/png") return "png";
  if (mediaType === "image/jpeg") return "jpg";
  if (mediaType === "image/webp") return "webp";
  if (mediaType === "image/gif") return "gif";
  return "bin";
}

function filenameForUrl(url: URL, mediaType: string): string {
  const fromPath = url.pathname.split("/").filter(Boolean).pop();
  if (fromPath && fromPath.includes(".")) return fromPath;
  return `fetched-file.${extensionForMediaType(mediaType)}`;
}

export const webFetchToolDefinition = zodToolDefinition({
  description:
    "Fetch and extract readable content from a specific URL. Use when you need details from a known page or document. Do not use for discovery when search is the first step.",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: true,
  },
  inputSchema: z.object({
    url: z.string().min(1).describe("HTTP(S) URL to fetch."),
  }),
  outputSchema: juniorToolOutputSchema,
});

/** Create the fetch tool with delivery guidance scoped to active file-send capability. */
export function createWebFetchTool(
  hooks: ToolHooks,
  options: {
    canSendFilesToActiveConversation?: boolean;
    /** Resolves each hostname before the fetch checks and pins it. */
    lookup: HostnameLookup;
  },
) {
  const override = hooks.toolOverrides?.webFetch;
  return zodTool({
    ...webFetchToolDefinition,
    execute: async ({ url }) => {
      if (override?.execute) {
        return override.execute({ url });
      }

      const safeUrl = await assertPublicUrl(url, options.lookup);
      const response = await withTimeout(
        fetchTextWithRedirects(safeUrl, MAX_REDIRECTS, options.lookup),
        FETCH_TIMEOUT_MS,
        "fetch",
      );
      const contentType = (
        response.headers.get("content-type") ?? ""
      ).toLowerCase();

      if (response.ok && contentType.startsWith("image/")) {
        // A cut image is not usable, so an image over the limit fails.
        const { bytes, truncated } = await readResponseBytes(
          response,
          MAX_FETCH_BYTES,
        );
        if (truncated) {
          throw new ToolInputError(
            "image response body too large. Use a smaller image or another URL.",
          );
        }

        const filename = filenameForUrl(
          safeUrl,
          contentType.split(";")[0] ?? "image/png",
        );
        const files = [
          {
            data: bytes,
            filename,
            mimeType: contentType.split(";")[0] ?? "application/octet-stream",
          },
        ];
        const fileRefs = hooks.writeGeneratedFiles
          ? await hooks.writeGeneratedFiles(files)
          : [];

        return {
          url: safeUrl.toString(),
          media_type: contentType,
          bytes: bytes.byteLength,
          images: fileRefs,
          delivery:
            fileRefs.length > 0
              ? options.canSendFilesToActiveConversation
                ? "Fetched images were written to sandbox paths. To share them, pass the returned image objects unchanged as sendFiles files."
                : "Fetched image was written to a sandbox path, but this runtime has no file-send tool for the active conversation."
              : "Fetched image bytes are available only in this tool result; this runtime has no file-send tool for the active conversation.",
        };
      }

      return await extractWebFetchResponse(safeUrl, response);
    },
  });
}
