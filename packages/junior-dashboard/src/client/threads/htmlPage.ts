import type { MessageAttachment } from "@sentry/junior/api/schema";
import * as z from "zod";

export const HTML_PAGE_MAX_BYTES = 2 * 1024 * 1024;

export const HTML_PAGE_MESSAGE_SOURCE = "junior-html-page";

export const HTML_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

export type HtmlPageTheme = {
  background: string;
  border: string;
  colorScheme: string;
  link: string;
  muted: string;
  surface: string;
  text: string;
};

const htmlPageMessageSchema = z.discriminatedUnion("type", [
  z.object({
    source: z.literal(HTML_PAGE_MESSAGE_SOURCE),
    frame: z.string(),
    type: z.literal("height"),
    height: z.number().nonnegative(),
  }),
  z.object({
    source: z.literal(HTML_PAGE_MESSAGE_SOURCE),
    frame: z.string(),
    type: z.literal("link"),
    href: z.string(),
  }),
]);

type HtmlPageMessage = z.output<typeof htmlPageMessageSchema>;

export function isHtmlPageAttachment(
  attachment: Pick<MessageAttachment, "bytes" | "contentType" | "filename">,
): boolean {
  const type = attachment.contentType.split(";", 1)[0]?.trim().toLowerCase();
  return (
    (type === "text/html" || /\.html?$/i.test(attachment.filename)) &&
    attachment.bytes > 0 &&
    attachment.bytes <= HTML_PAGE_MAX_BYTES
  );
}

export function isHtmlPageCard(card: {
  kind: string;
  plugin: string;
  subject?: { kind: string } | undefined;
}): boolean {
  return (
    card.kind === "object" &&
    card.plugin === "junior" &&
    card.subject?.kind === "html_page"
  );
}

export function readHtmlPageMessage(
  data: unknown,
  frameId: string,
): HtmlPageMessage | undefined {
  const message = htmlPageMessageSchema.safeParse(data);
  return message.success && message.data.frame === frameId
    ? message.data
    : undefined;
}

export function htmlPageLinkUrl(href: string): string | undefined {
  const url = URL.parse(href);
  return url && (url.protocol === "https:" || url.protocol === "http:")
    ? url.href
    : undefined;
}

export function htmlPageTitle(html: string): string | undefined {
  const page = new DOMParser().parseFromString(html, "text/html");
  const text = (value: string | null | undefined) =>
    value?.replace(/\s+/g, " ").trim() || undefined;
  return (
    text(page.title) ?? text(page.querySelector("h1, h2, h3")?.textContent)
  );
}

function bootstrapScript(frameId: string): string {
  const base = JSON.stringify({
    source: HTML_PAGE_MESSAGE_SOURCE,
    frame: frameId,
  });
  return `(() => {
  const post = (message) => parent.postMessage(Object.assign(${base}, message), "*");
  let last = 0;
  const send = () => {
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height !== last) {
      last = height;
      post({ type: "height", height });
    }
  };
  const observer = new ResizeObserver(send);
  observer.observe(document.documentElement);
  document.addEventListener("DOMContentLoaded", () => {
    if (document.body) observer.observe(document.body);
    send();
  });
  addEventListener("load", send);
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link) return;
    event.preventDefault();
    post({ type: "link", href: link.href });
  }, true);
  window.open = () => null;
  window.alert = window.confirm = window.prompt = () => undefined;
})();`;
}

function baseStyles(theme: HtmlPageTheme): string {
  return `:root {
  color-scheme: ${theme.colorScheme};
  --junior-background: ${theme.background};
  --junior-border: ${theme.border};
  --junior-link: ${theme.link};
  --junior-muted: ${theme.muted};
  --junior-surface: ${theme.surface};
  --junior-text: ${theme.text};
}
:where(html) { background: var(--junior-background); color: var(--junior-text); font: 14px/1.5 -apple-system, system-ui, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
:where(body) { margin: 0; padding: 16px; }
:where(h1, h2, h3, h4) { line-height: 1.25; margin: 0 0 0.5em; font-weight: 600; }
:where(h1) { font-size: 20px; }
:where(h2) { font-size: 17px; }
:where(h3) { font-size: 15px; }
:where(p, ul, ol, table, pre, details) { margin: 0 0 12px; }
:where(a) { color: var(--junior-link); }
:where(table) { border-collapse: collapse; width: 100%; font-size: 13px; }
:where(th, td) { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--junior-border); }
:where(th) { color: var(--junior-muted); font-weight: 500; }
:where(code, pre, kbd) { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
:where(:not(pre) > code) { background: var(--junior-surface); padding: 1px 5px; border-radius: 4px; }
:where(pre) { background: var(--junior-surface); border: 1px solid var(--junior-border); padding: 10px 12px; border-radius: 8px; overflow: auto; }
:where(summary) { cursor: pointer; }
:where(button, input, select, textarea) { font: inherit; color: inherit; }
:where(:focus-visible) { outline: 2px solid var(--junior-link); outline-offset: 2px; }`;
}

export function htmlPageSrcdoc(
  html: string,
  options: { frameId: string; theme: HtmlPageTheme },
): string {
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${HTML_PAGE_CSP}">`,
    `<meta name="referrer" content="no-referrer">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<script>${bootstrapScript(options.frameId)}</script>`,
    `<style>${baseStyles(options.theme)}</style>`,
  ].join("");
  return `<!doctype html>${head}${html}`;
}
