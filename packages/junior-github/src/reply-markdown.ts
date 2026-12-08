import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

// Enterprise Managed User logins, which can own repositories, end in
// `_shortcode`, such as `ada_acme`.
const LOGIN = "[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:_[A-Za-z0-9]+)?";
// A mention must not continue a word, path, domain, email, HTML entity,
// escape, or Slack token such as `<@U123>`. Not `@scope/name`, which is an
// npm package more often than a team.
const MENTION_PATTERN = new RegExp(
  `(?<![\\w.\\-/@&<\\\\])@(?<login>${LOGIN})(?![\\w/-]|\\.\\w)`,
  "g",
);

/** Return the source ranges of plain text, outside code, HTML, and links. */
function textSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  const visit = (node: Nodes) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (node.type === "text") {
      spans.push({ start, end });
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
  return spans;
}

/**
 * Replace each `@login` outside Markdown code and links with the `mention`
 * of the known person who linked that GitHub login. Other logins stay as
 * written. The model writes GitHub links itself.
 */
export function mentionGitHubLogins(
  text: string,
  mention: (login: string) => string | undefined,
): string {
  let result = "";
  let cursor = 0;
  for (const { start, end } of textSpans(text)) {
    result += text.slice(cursor, start);
    result += text
      .slice(start, end)
      .replace(
        MENTION_PATTERN,
        (reference, login: string) => mention(login) ?? reference,
      );
    cursor = end;
  }
  return result + text.slice(cursor);
}
