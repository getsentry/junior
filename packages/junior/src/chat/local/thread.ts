import { createHash } from "node:crypto";
import path from "node:path";

const LOCAL_THREAD_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function slugifyThreadAlias(alias: string): string | undefined {
  const trimmed = alias.trim();
  if (!LOCAL_THREAD_ALIAS_PATTERN.test(trimmed)) {
    return undefined;
  }
  return trimmed.toLowerCase().replaceAll(".", "-");
}

function workspaceKey(cwd: string): string {
  return createHash("sha256")
    .update(path.resolve(cwd))
    .digest("hex")
    .slice(0, 12);
}

export function normalizeLocalThreadId(input: {
  alias: string;
  cwd?: string;
}): string | undefined {
  const slug = slugifyThreadAlias(input.alias);
  if (!slug) {
    return undefined;
  }
  return `local:${workspaceKey(input.cwd ?? process.cwd())}:${slug}`;
}
