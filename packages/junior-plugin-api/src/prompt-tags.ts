// oxlint-disable-next-line no-control-regex -- these control characters are line breaks.
export const LINE_BREAK = /\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/;

export function labelLines(label: string, text: string): string[] {
  return text.split(LINE_BREAK).map((line) => `${label}${line}`);
}

export function escapeJsonLineBreaks(json: string): string {
  return json
    .replaceAll("\x85", "\\u0085")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export type PromptTagAttributes = Record<string, string | number | undefined>;

export function escapeTagText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeTagAttribute(value: string): string {
  return escapeTagText(value).replaceAll('"', "&quot;");
}

export function escapeTagTextAndQuotes(value: string): string {
  return escapeTagAttribute(value).replaceAll("'", "&apos;");
}

export function unescapeTagText(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

export function escapeClosingTags(value: string): string {
  return value.replaceAll("</", "&lt;/");
}

export function unescapeClosingTags(value: string): string {
  return value.replaceAll("&lt;/", "</");
}

export function escapeClosingTag(value: string, name: string): string {
  return value.replaceAll(`</${name}>`, `&lt;/${name}>`);
}

export function unescapeClosingTag(value: string, name: string): string {
  return value.replaceAll(`&lt;/${name}>`, `</${name}>`);
}

export function tagJson(value: unknown): string {
  return escapeJsonLineBreaks(JSON.stringify(value))
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
}

export function openingTag(
  name: string,
  attributes: PromptTagAttributes = {},
  escapeAttribute: (value: string) => string = escapeTagAttribute,
): string {
  const rendered = Object.entries(attributes).flatMap(([key, value]) =>
    value === undefined || value === ""
      ? []
      : [`${key}="${escapeAttribute(String(value))}"`],
  );
  return rendered.length ? `<${name} ${rendered.join(" ")}>` : `<${name}>`;
}

export function renderTag(
  name: string,
  attributes: PromptTagAttributes,
  body: readonly string[],
  escapeAttribute: (value: string) => string = escapeTagAttribute,
): string {
  return [
    openingTag(name, attributes, escapeAttribute),
    ...body,
    `</${name}>`,
  ].join("\n");
}

export function renderInlineTag(
  name: string,
  text: string,
  attributes: PromptTagAttributes = {},
): string {
  return `${openingTag(name, attributes, escapeTagAttribute)}${text}</${name}>`;
}

export function renderEmptyTag(
  name: string,
  attributes: PromptTagAttributes,
): string {
  return `${openingTag(name, attributes, escapeTagAttribute).slice(0, -1)} />`;
}

export function indentTagLines(block: string, prefix: string): string {
  const lines = block.split("\n");
  const last = lines.length - 1;
  return lines
    .map((line, index) =>
      index === 0 || index === last ? `${prefix}${line}` : line,
    )
    .join("\n");
}

export interface PromptTagBlock {
  body: string;
  end: number;
  opening: string;
  start: number;
}

function isLineStart(text: string, index: number): boolean {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const char = text[cursor];
    if (char === "\n") return true;
    if (char !== " " && char !== "\t") return false;
  }
  return true;
}

function openingTagIndex(text: string, name: string, from: number): number {
  const prefix = `<${name}`;
  for (
    let index = text.indexOf(prefix, from);
    index >= 0;
    index = text.indexOf(prefix, index + 1)
  ) {
    const next = text[index + prefix.length];
    if (
      (next === ">" || next === " " || next === "\n") &&
      isLineStart(text, index)
    ) {
      return index;
    }
  }
  return -1;
}

function blockAt(
  text: string,
  start: number,
  closeIndex: number,
  name: string,
): PromptTagBlock {
  const openingEnd = text.indexOf(">", start) + 1;
  let bodyStart = openingEnd;
  let bodyEnd = closeIndex;
  if (text[bodyStart] === "\n") bodyStart += 1;
  if (bodyEnd > bodyStart && text[bodyEnd - 1] === "\n") bodyEnd -= 1;
  return {
    body: text.slice(bodyStart, bodyEnd),
    end: closeIndex + `</${name}>`.length,
    opening: text.slice(start, openingEnd),
    start,
  };
}

export function findTag(
  text: string,
  name: string,
  from = 0,
): PromptTagBlock | undefined {
  const start = openingTagIndex(text, name, from);
  if (start < 0) return undefined;
  const openingEnd = text.indexOf(">", start);
  if (openingEnd < 0) return undefined;
  const closeIndex = text.indexOf(`</${name}>`, openingEnd + 1);
  if (closeIndex < 0) return undefined;
  return blockAt(text, start, closeIndex, name);
}

export function findTags(text: string, name: string): PromptTagBlock[] {
  const blocks: PromptTagBlock[] = [];
  for (
    let block = findTag(text, name);
    block;
    block = findTag(text, name, block.end)
  ) {
    blocks.push(block);
  }
  return blocks;
}

export function readTag(text: string, name: string): string | undefined {
  if (!startsWithTag(text, [name])) return undefined;
  const closing = `</${name}>`;
  if (!text.endsWith(closing)) return undefined;
  return blockAt(text, 0, text.length - closing.length, name).body;
}

export function startsWithTag(text: string, names: readonly string[]): boolean {
  return names.some(
    (name) => text.startsWith(`<${name}>`) || text.startsWith(`<${name} `),
  );
}

export function mentionsTag(text: string, names: readonly string[]): boolean {
  return names.some((name) =>
    [`<${name}`, `</${name}`].some((prefix) => {
      for (
        let index = text.indexOf(prefix);
        index >= 0;
        index = text.indexOf(prefix, index + 1)
      ) {
        const next = text[index + prefix.length];
        if (next === undefined || !/[\w-]/.test(next)) return true;
      }
      return false;
    }),
  );
}

export function stripTags(text: string, names: readonly string[]): string {
  let result = text;
  for (const name of names) {
    for (
      let start = openingTagIndex(result, name, 0);
      start >= 0;
      start = openingTagIndex(result, name, start)
    ) {
      const closing = `</${name}>`;
      const closeIndex = result.lastIndexOf(closing);
      if (closeIndex < start) break;
      let cut = start;
      while (cut > 0 && result[cut - 1] === "\n") cut -= 1;
      result = result.slice(0, cut) + result.slice(closeIndex + closing.length);
      start = cut;
    }
  }
  return result;
}
