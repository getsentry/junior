export const SHOW_HTML_PAGE_TOOL_NAME = "showHtmlPage";

export const HTML_PAGE_TITLE_MAX_LENGTH = 80;

export const HTML_PAGE_MAX_BYTES = 2 * 1024 * 1024;

export const HTML_PAGES_TOOL_SOURCE = {
  id: "html",
  description:
    "Show a finished HTML page, such as a chart, diagram, comparison, or mockup, inline in this conversation.",
} as const;

const FILENAME_MAX_LENGTH = 60;

export function htmlPageFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("-")
    .slice(0, FILENAME_MAX_LENGTH)
    .replace(/-+$/, "");
  return `${slug || "page"}.html`;
}
