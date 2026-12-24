import { posix } from "node:path";
import { markdownNodes, parseMarkdown } from "@sentry/junior-plugin-api";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";

const SANDBOX_LINK_ROOTS = [`${SANDBOX_WORKSPACE_ROOT}/`, "/tmp/"];

function isSandboxPath(url: string): boolean {
  return SANDBOX_LINK_ROOTS.some(
    (root) => url.startsWith(root) || url.startsWith(`file://${root}`),
  );
}

export function unlinkSandboxPaths(text: string): string {
  if (!SANDBOX_LINK_ROOTS.some((root) => text.includes(root))) return text;
  let result = "";
  let cursor = 0;
  for (const node of markdownNodes(parseMarkdown(text), ["link", "image"])) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined || !isSandboxPath(node.url)) {
      continue;
    }
    const label =
      node.type === "image"
        ? node.alt
        : text.slice(
            node.children.at(0)?.position?.start.offset ?? start,
            node.children.at(-1)?.position?.end.offset ?? start,
          );
    result += text.slice(cursor, start) + (label || posix.basename(node.url));
    cursor = end;
  }
  return result + text.slice(cursor);
}
