import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

export type MarkdownNode = Nodes;

export function parseMarkdown(text: string): Root {
  return fromMarkdown(text, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
}

export function markdownNodes<Type extends MarkdownNode["type"]>(
  tree: MarkdownNode,
  types: readonly Type[],
): Extract<MarkdownNode, { type: Type }>[] {
  const found: Extract<MarkdownNode, { type: Type }>[] = [];
  const visit = (node: MarkdownNode) => {
    if (isOfType(node, types)) found.push(node);
    else if ("children" in node)
      for (const child of node.children) visit(child);
  };
  visit(tree);
  return found;
}

function isOfType<Type extends MarkdownNode["type"]>(
  node: MarkdownNode,
  types: readonly Type[],
): node is Extract<MarkdownNode, { type: Type }> {
  return types.some((type) => type === node.type);
}

export interface MarkdownTextOptions {
  proseOnly?: boolean;
}

const INLINE_PARENTS = new Set<MarkdownNode["type"]>([
  "delete",
  "emphasis",
  "heading",
  "link",
  "linkReference",
  "paragraph",
  "strong",
  "tableCell",
]);

const NON_PROSE = new Set<MarkdownNode["type"]>(["code", "html", "image"]);

export function markdownText(
  node: MarkdownNode,
  options: MarkdownTextOptions = {},
): string {
  if (options.proseOnly && NON_PROSE.has(node.type)) return "";
  if (node.type === "image") return node.alt ?? "";
  if (node.type === "break") return " ";
  if ("value" in node) return node.value;
  if (!("children" in node)) return "";
  return node.children
    .map((child) => markdownText(child, options))
    .join(INLINE_PARENTS.has(node.type) ? "" : " ");
}

export function markdownPlainText(
  text: string,
  options: MarkdownTextOptions = {},
): string {
  return markdownText(parseMarkdown(text), options).replace(/\s+/g, " ").trim();
}
