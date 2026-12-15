import {
  OBJECT_FACTS_MAX_BYTES,
  objectFactsBytes,
  type ObjectAnnotation,
  type ObjectFacts,
  type ObjectLinkContext,
  type PluginObjectLinkDefinition,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { sentryApi, sentryData } from "./api.js";
import { sentryRegionOrigin } from "./region.js";
import {
  parseSentryTraceLink,
  SENTRY_TRACE_LINK_FILTERS,
  type SentryTraceLink,
} from "./trace-urls.js";

const TRACE_CACHE_TTL_MS = 60_000;
const MAX_SPANS = 12;
const MAX_PROJECTS = 5;
const DEFAULT_PERIOD = "14d";
const REFUSED = [400, 401, 403, 404];

type TraceFacts = Extract<ObjectFacts, { type: "trace" }>;

interface SentryTrace {
  title: string;
  facts: TraceFacts;
}

interface TraceNode {
  event_type?: string | undefined;
  op?: string | null | undefined;
  description?: string | null | undefined;
  name?: string | null | undefined;
  transaction?: string | null | undefined;
  project_slug?: string | null | undefined;
  start_timestamp: number;
  end_timestamp?: number | null | undefined;
  children?: TraceNode[] | undefined;
  errors?: unknown[] | undefined;
  occurrences?: unknown[] | undefined;
}

const traceNodeSchema: z.ZodType<TraceNode> = z.lazy(() =>
  z
    .object({
      event_type: z.string().optional(),
      op: z.string().nullish(),
      description: z.string().nullish(),
      name: z.string().nullish(),
      transaction: z.string().nullish(),
      project_slug: z.string().nullish(),
      start_timestamp: z.number(),
      end_timestamp: z.number().nullish(),
      children: z.array(traceNodeSchema).optional(),
      errors: z.array(z.unknown()).optional(),
      occurrences: z.array(z.unknown()).optional(),
    })
    .loose(),
);

const traceMetaSchema = z.object({
  errorsCount: z.number().int().nonnegative(),
  performanceIssuesCount: z.number().int().nonnegative(),
  spansCount: z.number().int().nonnegative(),
});

function text(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, 160) : undefined;
}

function nodeName(node: TraceNode): string | undefined {
  return text(node.description) ?? text(node.name) ?? text(node.transaction);
}

function ms(seconds: number): number {
  return Math.max(0, Math.round(seconds * 10_000) / 10);
}

function isSpan(node: TraceNode): boolean {
  return node.event_type === undefined || node.event_type === "span";
}

function byStart(a: TraceNode, b: TraceNode): number {
  return a.start_timestamp - b.start_timestamp;
}

function endOf(node: TraceNode): number {
  return node.end_timestamp ?? node.start_timestamp;
}

function traceProjects(roots: TraceNode[]): string[] {
  const projects = new Set<string>();
  const pending = [...roots];
  for (let i = 0; i < pending.length && projects.size < MAX_PROJECTS; i++) {
    const project = text(pending[i]!.project_slug);
    if (project) projects.add(project);
    pending.push(...(pending[i]!.children ?? []));
  }
  return [...projects];
}

function traceCard(
  link: SentryTraceLink,
  roots: TraceNode[],
  meta: z.infer<typeof traceMetaSchema>,
): SentryTrace | null {
  const spans = roots.filter(isSpan).sort(byStart);
  const root = spans[0];
  if (!root || meta.spansCount === 0) return null;
  const start = Math.min(...roots.map((node) => node.start_timestamp));
  const end = Math.max(...roots.map(endOf));
  const topLevel = [
    root,
    ...(root.children ?? []).filter(isSpan),
    ...spans.slice(1),
  ]
    .sort(byStart)
    .slice(0, MAX_SPANS);
  const rootName = text(root.transaction) ?? nodeName(root);
  const facts: TraceFacts = {
    type: "trace",
    rootOp: text(root.op),
    rootName,
    durationMs: ms(end - start),
    spanCount: meta.spansCount,
    errorCount: meta.errorsCount,
    performanceIssueCount: meta.performanceIssuesCount,
    projects: traceProjects(roots),
    spans: topLevel.map((node) => ({
      op: text(node.op),
      name: nodeName(node) ?? text(node.op) ?? "(no name)",
      startMs: ms(node.start_timestamp - start),
      durationMs: ms(endOf(node) - node.start_timestamp),
      issue: node.errors?.length || node.occurrences?.length ? true : undefined,
    })),
  };
  while (objectFactsBytes(facts) > OBJECT_FACTS_MAX_BYTES) facts.spans.pop();
  return { title: rootName ?? `Trace ${link.traceId.slice(0, 8)}`, facts };
}

async function readTrace(
  ctx: ObjectLinkContext,
  origin: string,
  link: SentryTraceLink,
): Promise<SentryTrace | null> {
  const path = { organization_id_or_slug: link.org, trace_id: link.traceId };
  const query = link.timestamp
    ? { timestamp: link.timestamp }
    : { statsPeriod: DEFAULT_PERIOD };
  const [metaResult, traceResult] = await Promise.all([
    sentryApi(
      ctx.viewerEgress,
      origin,
      "sentry.trace_meta.get",
    ).getOrganizationTraceMeta({ path, query }),
    sentryApi(
      ctx.viewerEgress,
      origin,
      "sentry.trace.get",
    ).getOrganizationTrace({ path, query }),
  ]);
  const metaData = sentryData(metaResult, REFUSED, "trace meta read");
  const traceData = sentryData(traceResult, REFUSED, "trace read");
  const meta = traceMetaSchema.safeParse(metaData);
  const roots = z.array(traceNodeSchema).safeParse(traceData);
  if (!meta.success || !roots.success) return null;
  return traceCard(link, roots.data, meta.data);
}

async function viewerTrace(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<{ link: SentryTraceLink; trace: SentryTrace } | null> {
  const link = parseSentryTraceLink(url);
  if (!link) return null;
  const trace = await ctx.cache.getOrLoad(
    `trace:${ctx.viewer.id}:${link.org}/${link.traceId}:${link.timestamp ?? DEFAULT_PERIOD}`,
    async () => {
      const origin = await sentryRegionOrigin(ctx, link.org);
      const value = origin ? await readTrace(ctx, origin, link) : null;
      return { value, ttlMs: TRACE_CACHE_TTL_MS };
    },
  );
  return trace && { link, trace };
}

async function canViewSentryTraceLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<boolean> {
  return (await viewerTrace(ctx, url)) !== null;
}

async function resolveSentryTraceLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const read = await viewerTrace(ctx, url);
  if (!read) return undefined;
  const { link, trace } = read;
  return {
    kind: "object",
    objectType: "trace",
    key: `trace:${link.org}/${link.traceId}`,
    label: link.traceId.slice(0, 8),
    title: trace.title,
    url: url.href.length <= 2048 ? url.href : null,
    displayType: "Sentry trace",
    facts: trace.facts,
  };
}

export const sentryTraceLinks: PluginObjectLinkDefinition = {
  canView: canViewSentryTraceLink,
  filters: SENTRY_TRACE_LINK_FILTERS,
  objectTypes: ["trace"],
  resolve: resolveSentryTraceLink,
};
