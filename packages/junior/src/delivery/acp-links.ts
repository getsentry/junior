import { posix } from "node:path";
import { markdownNodes, parseMarkdown } from "@sentry/junior-plugin-api";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";

const WEB_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const SANDBOX_ROOTS = [`${SANDBOX_WORKSPACE_ROOT}/`, "/tmp/"];
const WINDOWS_PATH = /^[a-z]:[\\/]/i;

function opensInClient(target: string): boolean {
  if (WINDOWS_PATH.test(target)) return true;
  const url = URL.canParse(target) ? new URL(target) : undefined;
  if (url && url.protocol !== "file:") return WEB_PROTOCOLS.has(url.protocol);
  const path = url?.pathname ?? target;
  return (
    path.startsWith("/") && !SANDBOX_ROOTS.some((root) => path.startsWith(root))
  );
}

function replaceWithLabels(text: string, type: "image" | "link"): string {
  let result = "";
  let cursor = 0;
  for (const node of markdownNodes(parseMarkdown(text), [type])) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined || opensInClient(node.url)) {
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

export function removeUnopenableLinks(text: string): string {
  return replaceWithLabels(replaceWithLabels(text, "image"), "link");
}
