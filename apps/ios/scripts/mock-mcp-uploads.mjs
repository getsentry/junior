// File uploads of the mock MCP server: the `createAttachmentUpload` tool and
// the send check that `uploadIds` need, the same as the real operation in
// `packages/junior/src/conversations/operations` and `mcpSendInputError`.
import { conversationId, idempotencyKey, MANAGE } from "./mock-mcp-inputs.mjs";

/** Refuse a send that cannot form one message, like `mcpSendInputError`. */
export function requireSendInput({ key, message, uploadIds }) {
  if (!uploadIds?.length) {
    if (!message) throw new Error("Add a message or a file.");
    return;
  }
  if (!key) {
    throw new Error("Pass the `idempotencyKey` that reserved the uploads.");
  }
}

/**
 * Build `createAttachmentUpload` over the mock dashboard upload routes.
 * `apiJson` calls the mock dashboard API, and `origin` is the mock server.
 */
export function createAttachmentUploadTool({ apiJson, origin }) {
  return {
    name: "createAttachmentUpload",
    scope: "conversations:write",
    title: "Create attachment upload",
    description:
      "Reserve an upload for one file. Send the file bytes with the request in `target`, then pass `uploadId` in `uploadIds` of the message that attaches it.",
    annotations: { ...MANAGE, idempotentHint: false },
    input: {
      filename: {
        type: "string",
        trim: true,
        min: 1,
        max: 255,
        description: "File name, such as `screenshot.png`.",
      },
      contentType: {
        type: "string",
        trim: true,
        max: 127,
        description: "Media type of the file, such as `image/png`.",
      },
      bytes: {
        type: "integer",
        min: 1,
        description: "Exact size of the file in bytes.",
      },
      conversationId: {
        ...conversationId,
        optional: true,
        description:
          "Conversation that the message goes to. Omit it for the first message of a new conversation.",
      },
      idempotencyKey: {
        ...idempotencyKey,
        optional: false,
        description:
          "`idempotencyKey` of the message that attaches the file. Send the message with the same key.",
      },
    },
    async run(file) {
      const upload = await apiJson("POST", "/attachment-uploads", file);
      // The mock takes the bytes at its own route, so the target is a full
      // URL, as a signed storage URL is.
      return {
        ...upload,
        target: { ...upload.target, url: `${origin}${upload.target.url}` },
      };
    },
  };
}
