// What every mock MCP tool module shares.

/** A tool error that the client model can read, like `mcpToolError`. */
export class ToolError extends Error {}

export const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
};
export const cursorParam = (description) => ({
  type: "string",
  min: 1,
  max: 1_000,
  optional: true,
  description,
});
