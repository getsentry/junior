import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import { threadAttachmentResponse } from "@/threads/attachments";
import { mcpThreadIdSchema } from "../thread";
import {
  apiToolError,
  isThreadParticipant,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

// The dashboard text preview reads the same amount.
const MAX_TEXT_BYTES = 512 * 1024;

// Read at most `limit` bytes of a body and stop the rest of the download.
async function readPrefix(
  body: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < limit) {
      // oxlint-disable-next-line no-await-in-loop -- Chunks arrive in order.
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).subarray(0, limit);
}

// Return the UTF-8 text of the bytes, or undefined for a binary file. A cut
// file can end inside a character, which `stream` drops instead of failing.
function decodeText(bytes: Uint8Array, cut: boolean): string | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, {
      stream: cut,
    });
  } catch {
    return undefined;
  }
  return text.includes("\u0000") ? undefined : text;
}

/**
 * Register `readThreadAttachment`, which returns the text of one file in a
 * Thread. MCP clients have no dashboard session for the attachment route,
 * and a signed download URL would put a bearer credential in the client's
 * model context.
 */
export function registerReadThreadAttachmentTool(
  server: McpServer,
  { app, attachmentStorage, user }: McpToolContext,
): void {
  server.registerTool(
    "readThreadAttachment",
    {
      title: "Read thread attachment",
      description:
        "Read the text of one file in a thread, such as a file that a message attaches. It returns up to 512 KiB of UTF-8 text. A file that is not text, such as an image, returns an error.",
      inputSchema: {
        threadId: mcpThreadIdSchema,
        attachmentId: z
          .string()
          .min(1)
          .max(200)
          .describe(
            "`id` of a file in a message's `attachments`, from getThread or listThreadMessages.",
          ),
      },
      outputSchema: {
        text: z.string(),
        truncated: z
          .literal(true)
          .optional()
          .describe("Set when the file is longer than `text`."),
      },
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
    },
    async ({ attachmentId, threadId }) => {
      if (!(await isThreadParticipant(app.sql.db(), user, threadId))) {
        return mcpToolError("Thread not found.");
      }
      let response: Response;
      try {
        response = await threadAttachmentResponse(app, {
          attachmentId,
          conversationId: threadId,
          download: true,
          headOnly: false,
          // One byte past the cap tells a longer file from one at the cap.
          range: `bytes=0-${MAX_TEXT_BYTES}`,
          storage: attachmentStorage,
          viewer: user,
        });
      } catch (error) {
        return apiToolError(error);
      }
      // An empty file answers 416 with no body.
      const bytes = response.body
        ? await readPrefix(response.body, MAX_TEXT_BYTES + 1)
        : new Uint8Array();
      const truncated = bytes.byteLength > MAX_TEXT_BYTES;
      const text = decodeText(bytes.subarray(0, MAX_TEXT_BYTES), truncated);
      if (text === undefined) {
        return mcpToolError(
          "The file is not text. Open it from the thread's dashboard link.",
        );
      }
      return mcpToolResult({
        text,
        ...(truncated ? { truncated: true as const } : undefined),
      });
    },
  );
}
