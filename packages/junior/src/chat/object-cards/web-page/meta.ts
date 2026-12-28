import { type DefaultTreeAdapterMap, parse } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

export interface PageMeta {
  author?: string | undefined;
  description?: string | undefined;
  images: string[];
  media?: "video" | undefined;
  siteName?: string | undefined;
  title?: string | undefined;
}

function isElement(node: Node, tagName: string): node is Element {
  return "tagName" in node && node.tagName === tagName;
}

function children(node: Node): Node[] {
  return "childNodes" in node ? node.childNodes : [];
}

function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

function text(node: Node): string {
  if (node.nodeName === "#text" && "value" in node) return node.value;
  return children(node).map(text).join("");
}

function clean(value: string | undefined): string | undefined {
  return value?.replace(/\s+/g, " ").trim() || undefined;
}

export function parsePageMeta(html: string): PageMeta {
  const root = children(parse(html)).find((node) => isElement(node, "html"));
  const head = root && children(root).find((node) => isElement(node, "head"));
  const tags = new Map<string, string>();
  let title: string | undefined;
  for (const node of head ? children(head) : []) {
    if (isElement(node, "title")) title ??= clean(text(node));
    if (!isElement(node, "meta")) continue;
    const name = (
      attribute(node, "property") ?? attribute(node, "name")
    )?.toLowerCase();
    const content = clean(attribute(node, "content"));
    if (name && content && !tags.has(name)) tags.set(name, content);
  }
  const first = (...names: string[]) =>
    names.map((name) => tags.get(name)).find(Boolean);
  return {
    author: first("author", "twitter:creator"),
    description: first("og:description", "twitter:description", "description"),
    images: [
      "og:image:secure_url",
      "og:image",
      "og:image:url",
      "twitter:image",
      "twitter:image:src",
    ].flatMap((name) => tags.get(name) ?? []),
    media:
      tags.get("og:type")?.startsWith("video") ||
      first("og:video", "og:video:url")
        ? "video"
        : undefined,
    siteName: first("og:site_name", "application-name"),
    title: first("og:title", "twitter:title") ?? title,
  };
}
