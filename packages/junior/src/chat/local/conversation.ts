import { createHash } from "node:crypto";
import path from "node:path";

/** Local tenant of CLI Conversations. */
export const CLI_LOCAL_TENANT_ID = "cli";

const LOCAL_CONVERSATION_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function slugifyConversationAlias(alias: string): string | undefined {
  const trimmed = alias.trim();
  if (!LOCAL_CONVERSATION_ALIAS_PATTERN.test(trimmed)) {
    return undefined;
  }
  return trimmed.toLowerCase().replaceAll(".", "-");
}

/** Hash the resolved cwd into the stable workspace segment of local conversation ids. */
function workspaceKey(cwd: string): string {
  return createHash("sha256")
    .update(path.resolve(cwd))
    .digest("hex")
    .slice(0, 12);
}

/** Normalize a local CLI conversation alias into the durable conversation id. */
export function normalizeLocalConversationId(input: {
  alias: string;
  cwd?: string;
}): string | undefined {
  const slug = slugifyConversationAlias(input.alias);
  if (!slug) {
    return undefined;
  }
  return `local:${workspaceKey(input.cwd ?? process.cwd())}:${slug}`;
}
