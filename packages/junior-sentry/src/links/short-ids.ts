import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { ORG_SLUG_PATTERN } from "./urls.js";

const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,99}$/i;
const SUFFIX = "(?=[0-9]*[A-HJKMNP-TV-Z])[0-9A-HJKMNP-TV-Z]{1,13}";
const START = "(?<![\\w.\\-/@&<\\\\])";
const END = "(?![\\w-])";

function textRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const visit = (node: Nodes) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (node.type === "text") {
      ranges.push([start, end]);
    } else if (
      node.type !== "link" &&
      node.type !== "linkReference" &&
      "children" in node
    ) {
      for (const child of node.children) visit(child);
    }
  };
  visit(
    fromMarkdown(text, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    }),
  );
  return ranges;
}

export function linkifySentryShortIds(
  text: string,
  config: Record<string, string>,
): string {
  const org = config["org"]?.trim().toLowerCase() ?? "";
  const project = config["project"]?.trim() ?? "";
  if (!ORG_SLUG_PATTERN.test(org) || !SLUG_PATTERN.test(project)) return text;
  const prefix = project.toUpperCase();
  const pattern = new RegExp(`${START}${prefix}-${SUFFIX}${END}`, "g");
  let result = "";
  let cursor = 0;
  for (const [start, end] of textRanges(text)) {
    result += text.slice(cursor, start);
    result += text
      .slice(start, end)
      .replace(
        pattern,
        (shortId) =>
          `[${shortId}](https://${org}.sentry.io/issues/${shortId}/)`,
      );
    cursor = end;
  }
  return result + text.slice(cursor);
}
