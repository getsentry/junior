/** Paths of Junior's MCP server. */
export const MCP_PATH = "/api/mcp";
export const MCP_RESOURCE_METADATA_PATH =
  "/.well-known/oauth-protected-resource/api/mcp";
/** Profile photos for MCP clients, which send the MCP bearer token. */
export const MCP_AVATAR_PATH_PREFIX = "/api/mcp/avatars/";
export const MCP_AVATAR_PATH = `${MCP_AVATAR_PATH_PREFIX}:identityId`;
