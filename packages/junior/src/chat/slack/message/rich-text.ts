/**
 * Markdown for a Slack message that a person wrote with content that `text`
 * cannot hold, such as a pasted table. `text` puts an undocumented phrase,
 * such as ", with interactive elements", where that block is, so the agent
 * read the phrase as the request and never saw the content.
 */
import { renderBlockText } from "@/chat/slack/message/blocks";

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNode(value: unknown): Node | undefined {
  return isNode(value) ? value : undefined;
}

function children(node: Node): Node[] {
  const value = node["elements"];
  return Array.isArray(value) ? value.filter(isNode) : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function styled(text: string, style: Node | undefined): string {
  if (!text.trim() || !style) return text;
  let out = text;
  if (style["code"]) out = `\`${out}\``;
  if (style["strike"]) out = `~~${out}~~`;
  if (style["italic"]) out = `_${out}_`;
  if (style["bold"]) out = `**${out}**`;
  return out;
}

function renderInline(node: Node): string {
  const style = asNode(node["style"]);
  switch (node["type"]) {
    case "text":
      return styled(str(node["text"]), style);
    case "link": {
      const url = str(node["url"]);
      const text = str(node["text"]);
      return styled(text && text !== url ? `[${text}](${url})` : url, style);
    }
    case "user":
      return `<@${str(node["user_id"])}>`;
    case "channel":
      return `<#${str(node["channel_id"])}>`;
    case "usergroup":
      return `<!subteam^${str(node["usergroup_id"])}>`;
    case "broadcast":
      return `<!${str(node["range"])}>`;
    case "emoji":
      return `:${str(node["name"])}:`;
    case "date":
      return str(node["fallback"]);
    case "color":
      return str(node["value"]);
    default:
      return str(node["text"]);
  }
}

function renderSection(node: Node): string {
  return children(node).map(renderInline).join("");
}

function renderList(node: Node): string {
  const indent = "  ".repeat(Number(node["indent"]) || 0);
  const ordered = node["style"] === "ordered";
  const offset = Number(node["offset"]) || 0;
  return children(node)
    .map(
      (item, index) =>
        `${indent}${ordered ? `${offset + index + 1}.` : "-"} ${renderSection(item)}`,
    )
    .join("\n");
}

function renderRichTextElement(node: Node): string {
  switch (node["type"]) {
    case "rich_text_list":
      return renderList(node);
    case "rich_text_preformatted":
      return `\`\`\`\n${children(node)
        .map((child) => str(child["text"]) || renderInline(child))
        .join("")}\n\`\`\``;
    case "rich_text_quote":
      return renderSection(node)
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    default:
      return renderSection(node);
  }
}

function renderRichText(block: Node): string {
  return children(block).map(renderRichTextElement).join("\n").trim();
}

function renderCell(cell: unknown): string {
  const node = asNode(cell);
  if (!node) return "";
  const text =
    node["type"] === "rich_text"
      ? renderRichText(node)
      : node["type"] === "raw_number"
        ? String(node["value"] ?? node["text"] ?? "")
        : str(node["text"]);
  return text
    .replace(/\s*\n\s*/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|");
}

function renderTable(block: Node): string {
  const rows = Array.isArray(block["rows"])
    ? block["rows"].map((row: unknown) =>
        Array.isArray(row) ? row.map(renderCell) : [],
      )
    : [];
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (width === 0) return "";
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const [header = [], ...body] = rows;
  return [
    line(header),
    line(Array.from({ length: width }, () => "---")),
    ...body.map(line),
  ].join("\n");
}

/**
 * Whether a person's message has a block beside its `rich_text`. The composer
 * writes only `rich_text` for content that `text` holds.
 */
export function hasBlockBesideRichText(blocks: unknown): blocks is unknown[] {
  if (!Array.isArray(blocks)) return false;
  const types = blocks.map((block) => asNode(block)?.["type"]);
  return types.includes("rich_text") && types.some((t) => t !== "rich_text");
}

/** Render a message's blocks as Markdown, in order, tables included. */
export function renderRichTextBlocks(blocks: unknown[]): string {
  return blocks
    .map((block) => {
      const node = asNode(block);
      if (node?.["type"] === "rich_text") return renderRichText(node);
      if (node?.["type"] === "table") return renderTable(node);
      return renderBlockText([block]);
    })
    .filter(Boolean)
    .join("\n\n")
    .trim();
}
