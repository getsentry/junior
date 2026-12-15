import {
  markdownText,
  objectSummary,
  parseMarkdown,
  type ImageSourceContext,
  type ObjectAnnotation,
  type ObjectLinkContext,
  type PluginObjectLinkDefinition,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

const PAGE_READ_TTL_MS = 30_000;

const PAGE_ID_PATTERN =
  /(?:^|-)([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const DISPLAY_TYPES = {
  database: "Notion database",
  page: "Notion page",
} as const;

const fetchedSchema = z.object({
  metadata: z.object({ type: z.string() }),
  title: z.string(),
  text: z.string().optional().catch(undefined),
  icon: z.unknown().optional(),
  cover: z.unknown().optional(),
  page_last_edited_at: z.iso
    .datetime({ offset: true })
    .optional()
    .catch(undefined),
});

const emojiIconSchema = z.object({
  type: z.literal("emoji"),
  emoji: z.string().min(1),
});
const coverSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("external"),
    external: z.object({ url: z.string() }),
  }),
  z.object({ type: z.literal("file"), file: z.object({ url: z.string() }) }),
]);

export type NotionCover =
  | { type: "external"; url: string }
  | { type: "file"; url: string };

export interface NotionPage {
  cover?: NotionCover;
  editedAt?: string;
  id: string;
  summary?: string | undefined;
  title: string;
  type: keyof typeof DISPLAY_TYPES;
}

type ViewerReadContext = Pick<
  ObjectLinkContext | ImageSourceContext,
  "cache" | "viewer" | "viewerMcp"
>;

export function isNotionPageId(value: string): boolean {
  return /^[0-9a-f]{32}$/.test(value);
}

export function notionPageId(url: URL): string | undefined {
  const segment =
    url.searchParams.get("p") ?? url.pathname.split("/").filter(Boolean).at(-1);
  const match = segment?.match(PAGE_ID_PATTERN)?.[1];
  return match?.replaceAll("-", "").toLowerCase();
}

function httpsUrl(value: string): URL | undefined {
  const url = URL.parse(value);
  return url?.protocol === "https:" ? url : undefined;
}

function parseCover(value: unknown): NotionCover | undefined {
  const cover = coverSchema.safeParse(value);
  if (!cover.success) return undefined;
  if (cover.data.type === "external") {
    const url = httpsUrl(cover.data.external.url);
    return url ? { type: "external", url: url.href } : undefined;
  }
  const url = httpsUrl(cover.data.file.url);
  return url
    ? { type: "file", url: `${url.origin}${url.pathname}` }
    : undefined;
}

function lineProse(line: string): string {
  let [node] = parseMarkdown(line).children;
  while (node?.type === "list" || node?.type === "blockquote") {
    node =
      node.type === "list" ? node.children[0]?.children[0] : node.children[0];
  }
  return node?.type === "paragraph"
    ? markdownText(node, { proseOnly: true })
    : "";
}

function pageSummary(text: string | undefined): string | undefined {
  // oxlint-disable-next-line junior/no-prompt-tag-matching -- Notion's response format
  const body = text?.match(/<content>([\s\S]*?)<\/content>/)?.[1] ?? "";
  for (const line of body.split("\n")) {
    const summary = objectSummary(lineProse(line).replace(/[<>]/g, ""));
    if (summary) return summary;
  }
  return undefined;
}

function parseJsonText(content: Array<{ type: string; text?: string }>) {
  const text = content.find((part) => part.type === "text")?.text;
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function notionFetch(
  ctx: ViewerReadContext,
  id: string,
): Promise<z.output<typeof fetchedSchema> | undefined> {
  const result = await ctx.viewerMcp.callTool({
    name: "notion-fetch",
    arguments: { id },
  });
  if (result.status !== "success") return undefined;
  return fetchedSchema.safeParse(
    result.structuredContent ?? parseJsonText(result.content),
  ).data;
}

async function fetchPage(
  ctx: ViewerReadContext,
  id: string,
): Promise<NotionPage | null> {
  const page = await notionFetch(ctx, id);
  const type = page?.metadata.type;
  if (!page || (type !== "page" && type !== "database")) return null;
  const icon = emojiIconSchema.safeParse(page.icon);
  const title = page.title.trim() || "Untitled";
  const cover = parseCover(page.cover);
  return {
    id,
    type,
    title:
      icon.success && !title.startsWith(icon.data.emoji)
        ? `${icon.data.emoji} ${title}`
        : title,
    ...(type === "page" ? { summary: pageSummary(page.text) } : undefined),
    ...(page.page_last_edited_at
      ? { editedAt: page.page_last_edited_at }
      : undefined),
    ...(cover ? { cover } : undefined),
  };
}

export async function readViewerPage(
  ctx: ViewerReadContext,
  id: string,
): Promise<NotionPage | undefined> {
  const page = await ctx.cache.getOrLoad(
    `page:${ctx.viewer.id}:${id}`,
    async () => ({ value: await fetchPage(ctx, id), ttlMs: PAGE_READ_TTL_MS }),
  );
  return page ?? undefined;
}

export async function readSignedCoverUrl(
  ctx: ViewerReadContext,
  page: NotionPage,
): Promise<string | undefined> {
  const cover = coverSchema.safeParse((await notionFetch(ctx, page.id))?.cover);
  if (!cover.success || cover.data.type !== "file") return undefined;
  const url = httpsUrl(cover.data.file.url);
  return url && `${url.origin}${url.pathname}` === page.cover?.url
    ? url.href
    : undefined;
}

async function canViewNotionLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<boolean> {
  const id = notionPageId(url);
  return !!id && !!(await readViewerPage(ctx, id));
}

async function resolveNotionLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const id = notionPageId(url);
  const page = id && (await readViewerPage(ctx, id));
  if (!page) return undefined;
  const editedAtMs = page.editedAt ? Date.parse(page.editedAt) : Number.NaN;
  return {
    kind: "object",
    objectType: "document",
    key: page.id,
    label: page.title.slice(0, 80),
    title: page.title.slice(0, 512),
    url: url.href,
    displayType: DISPLAY_TYPES[page.type],
    sourceUpdatedAt: page.editedAt,
    facts: {
      type: "document",
      summary: page.summary,
      modifiedAt: page.editedAt,
      thumbnailUrl: page.cover
        ? ctx.imagePath(
            page.id,
            Number.isFinite(editedAtMs) ? String(editedAtMs) : undefined,
          )
        : undefined,
    },
  };
}

export const notionPageLinks: PluginObjectLinkDefinition = {
  cacheCards: true,
  filters: [
    { host: "notion.so" },
    { host: "www.notion.so" },
    { host: "app.notion.com" },
    { host: "*.notion.site" },
  ],
  canView: canViewNotionLink,
  objectTypes: ["document"],
  resolve: resolveNotionLink,
  webPageFallback: true,
};
