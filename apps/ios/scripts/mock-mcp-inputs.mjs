// The annotations and input fields that the mock MCP tools share, the same
// as the real tools in `packages/junior/src/api/mcp/tools` and the operations
// in `packages/junior/src/<feature>/operations`.

export const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
};
export const MANAGE = { ...READ_ONLY, readOnlyHint: false };
export const DESTRUCTIVE = { ...MANAGE, destructiveHint: true };
export const SEND = {
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
  readOnlyHint: false,
};

export const conversationId = {
  type: "string",
  min: 1,
  description:
    "Conversation id from searchConversations or createConversation.",
};
export const messageText = {
  type: "string",
  trim: true,
  max: 32_000,
  description: "Message text. It can be empty when the message attaches files.",
};
export const uploadIds = {
  type: "array",
  items: { type: "string", minLength: 1, maxLength: 64 },
  max: 10,
  optional: true,
  description:
    "Files to attach: each `uploadId` from createAttachmentUpload, reserved with the same `idempotencyKey`.",
};
export const conversationTitle = {
  type: "string",
  trim: true,
  min: 1,
  max: 200,
};
export const idempotencyKey = {
  type: "string",
  trim: true,
  min: 1,
  max: 200,
  optional: true,
  description:
    "Reuse the same key to retry without sending the message twice. Omit it to send a new message.",
};
export const cursorParam = (description) => ({
  type: "string",
  min: 1,
  max: 1_000,
  optional: true,
  description,
});
