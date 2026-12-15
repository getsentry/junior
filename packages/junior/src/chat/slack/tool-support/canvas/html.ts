import { NodeHtmlMarkdown } from "node-html-markdown";

const canvasHtmlConverter = new NodeHtmlMarkdown(
  {
    bulletMarker: "-",
    codeBlockStyle: "fenced",
    maxConsecutiveNewlines: 2,
  },
  {
    lnk: ({ node }) => ({
      prefix: "[",
      postfix: `](${node.getAttribute("href") ?? ""})`,
    }),
  },
);

const listItemTranslator = canvasHtmlConverter.translators.get("li");
canvasHtmlConverter.translators.set("li", (context) => {
  const config =
    typeof listItemTranslator === "function"
      ? listItemTranslator(context)
      : listItemTranslator;
  const section = context.node.closest("[data-section-style]");
  if (section?.getAttribute("data-section-style") !== "7") {
    return config;
  }
  const checkbox = context.node.classList.contains("checked") ? "[x] " : "[ ] ";
  return { ...config, prefix: `${config?.prefix ?? ""}${checkbox}` };
});

const leadingHtmlTag = /^\s*<[a-z][a-z0-9-]*[\s/>]/i;

export function canvasBodyToMarkdown(body: string, title?: string): string {
  if (!leadingHtmlTag.test(body)) {
    return body;
  }
  const markdown = canvasHtmlConverter.translate(body).trim();
  const titleHeading = title
    ? canvasHtmlConverter.translate(`<h1>${escapeHtml(title)}</h1>`).trim()
    : undefined;
  if (titleHeading && markdown.split("\n", 1)[0] === titleHeading) {
    return markdown.slice(titleHeading.length).trimStart();
  }
  return markdown;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
