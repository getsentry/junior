import * as z from "zod";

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

export const MCP_SCOPE_DESCRIPTIONS: Record<McpScope, string> = {
  "conversations:read":
    "List and read the conversations that you started or take part in, and read your own name and email",
  "conversations:manage":
    "Archive, pin, rename, and mark your conversations read, stop a running Turn, cancel queued messages, and rename your Spaces or change their instructions",
  "conversations:write":
    "Start conversations and send messages as you. Each message starts agent work",
  "inbox_items:read": "List and read your inbox items",
  "automations:read":
    "List and read the automations that you can see, their runs, and their versions",
  "automations:manage":
    "Edit, pause, resume, and delete the automations that you can see, and restore their versions",
  "automations:write":
    "Create automations, and run the automations that you can see now. Each run starts agent work",
};

export const MCP_ALL_SCOPES = MCP_SCOPES.join(" ");

const RENAMED_MCP_SCOPES: Readonly<Record<string, McpScope>> = {
  "review_items:read": "inbox_items:read",
};

function scopeNames(value: string): string[] {
  return value
    .split(" ")
    .filter(Boolean)
    .map((name) => RENAMED_MCP_SCOPES[name] ?? name);
}

export function parseMcpScopes(value: string): McpScope[] | undefined {
  const names = scopeNames(value);
  if (names.length === 0) return undefined;
  if (!names.every((name) => (MCP_SCOPES as readonly string[]).includes(name)))
    return undefined;
  return MCP_SCOPES.filter((scope) => names.includes(scope));
}

export const mcpScopeValueSchema = z
  .string()
  .refine(
    (value) => parseMcpScopes(value)?.join(" ") === scopeNames(value).join(" "),
  );

export const API_SCOPE = "api";

export const API_SCOPE_DESCRIPTION =
  "Act as you, with the same access you have in the dashboard";

export const grantScopeValueSchema = z.union([
  mcpScopeValueSchema,
  z.literal(API_SCOPE),
]);
