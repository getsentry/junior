export const MCP_SCOPES = [
  "conversations:read",
  "conversations:manage",
  "conversations:write",
  "inbox_items:read",
  "automations:read",
  "automations:manage",
  "automations:write",
] as const;

export type McpScope = (typeof MCP_SCOPES)[number];
