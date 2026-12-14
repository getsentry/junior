import type { ESTree } from "@oxlint/plugins";

const NAME = "[A-Za-z][\\w-]*";
const ATTRIBUTES = `(?:\\s+[a-z_][\\w-]*="[^"]*")*`;

const CLOSING_TAG = new RegExp(`(?:<|&lt;)/${NAME}(?:>|&gt;)`);
const EMPTY_TAG = new RegExp(`<${NAME}${ATTRIBUTES}\\s*/>`);
const OPENING_LINE = new RegExp(`^[ \\t]*<${NAME}${ATTRIBUTES}>[ \\t]*$`, "m");
const OPENING_WITH_ATTRIBUTE = new RegExp(
  `^[ \\t]*<${NAME}\\s+[a-z_][\\w-]*="`,
  "m",
);
export function findTagSyntax(text: string) {
  return (
    CLOSING_TAG.exec(text)?.[0] ??
    EMPTY_TAG.exec(text)?.[0] ??
    (text.includes("\n") ? OPENING_LINE.exec(text)?.[0].trim() : undefined) ??
    OPENING_WITH_ATTRIBUTE.exec(text)?.[0].trim()
  );
}

export function findDynamicTag(
  text: string,
  expression: ESTree.Node | undefined,
) {
  if (text.endsWith("</")) return "</";
  if (!text.endsWith("<")) return undefined;
  const name =
    expression?.type === "Identifier"
      ? expression.name
      : expression?.type === "MemberExpression" &&
          expression.property.type === "Identifier"
        ? expression.property.name
        : "";
  return /tag/i.test(name) ? "<" : undefined;
}

const SEARCHED_TAG = new RegExp(`</?${NAME}(?=[>\\s]|$)`);

export function findSearchedTag(text: string) {
  return SEARCHED_TAG.exec(text)?.[0];
}

const REGEX_TAG =
  /(?<!\(\?|\\k)<(?:\\?\/)?\??(?:[A-Za-z][\w-]*(?=>|\\[bs]|[\s[(|?)$])|\(\?:[A-Za-z])/;

export function findRegexTag(pattern: string) {
  return REGEX_TAG.exec(pattern)?.[0];
}

export const SEARCH_METHODS = new Set([
  "endsWith",
  "includes",
  "indexOf",
  "lastIndexOf",
  "match",
  "matchAll",
  "replace",
  "replaceAll",
  "search",
  "split",
  "startsWith",
]);

export function staticString(
  node: ESTree.Node | null | undefined,
): string | undefined {
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

export function calledMethod(node: ESTree.CallExpression) {
  const callee = node.callee;
  if (callee.type !== "MemberExpression" || callee.computed) return undefined;
  return callee.property.type === "Identifier"
    ? callee.property.name
    : undefined;
}
