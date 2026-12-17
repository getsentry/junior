import * as z from "zod";
import type { PluginContext, User } from "./context";
import type { ObjectAnnotation } from "./object-annotations";
import type { ObjectType } from "./object-presentation";
import type { PluginEgress, PluginViewerMcp } from "./tools";

const hostSchema = z
  .string()
  .regex(
    /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?$/,
    "Use a lowercase host, or `*.` and a lowercase domain.",
  );
const pathSchema = z.string().max(500).startsWith("/");
const pathPatternSchema = pathSchema.regex(
  /^(\/([^/*]+|\*))+$/,
  "Use `/` segments. A `*` segment matches one segment.",
);

const urlFilterFields = {
  scheme: z.enum(["https", "http", "mailto"]).optional(),
  host: hostSchema.optional(),
  path: pathSchema.optional(),
  pathPattern: pathPatternSchema.optional(),
  pathPrefix: pathSchema.optional(),
};

type FilterFields = {
  host?: string | undefined;
  path?: string | undefined;
  pathPattern?: string | undefined;
  pathPrefix?: string | undefined;
  scheme?: "https" | "http" | "mailto" | undefined;
};

function oneOrNoPath(filter: FilterFields): boolean {
  return (
    [filter.path, filter.pathPattern, filter.pathPrefix].filter(
      (value) => value !== undefined,
    ).length <= 1
  );
}

function hostForScheme(filter: FilterFields): boolean {
  return filter.scheme === "mailto"
    ? filter.host === undefined && !hasPathFilter(filter)
    : filter.host !== undefined;
}

const ONE_PATH = "Give at most one of path, pathPattern, and pathPrefix.";
const HOST_FOR_SCHEME =
  "An http or https filter needs a host. A mailto filter has no host or path.";

const targetFilterSchema = z
  .strictObject(urlFilterFields)
  .refine(oneOrNoPath, ONE_PATH)
  .refine(hostForScheme, HOST_FOR_SCHEME);

export const objectLinkFilterSchema = z
  .strictObject({
    ...urlFilterFields,
    target: z
      .strictObject({
        param: z.string().min(1).max(100),
        filters: z.array(targetFilterSchema).min(1).max(20),
      })
      .optional(),
  })
  .refine(oneOrNoPath, ONE_PATH)
  .refine(hostForScheme, HOST_FOR_SCHEME);
export type ObjectLinkFilter = z.output<typeof objectLinkFilterSchema>;

function hasPathFilter(filter: {
  path?: string | undefined;
  pathPattern?: string | undefined;
  pathPrefix?: string | undefined;
}): boolean {
  return (
    filter.path !== undefined ||
    filter.pathPattern !== undefined ||
    filter.pathPrefix !== undefined
  );
}

function normalizedPath(url: URL): string {
  const path = url.pathname;
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

export function objectLinkFilterMatches(
  filter: ObjectLinkFilter,
  url: URL,
): boolean {
  if (url.protocol !== `${filter.scheme ?? "https"}:`) return false;
  if (filter.host !== undefined) {
    const host = url.host.toLowerCase();
    const matches = filter.host.startsWith("*.")
      ? host.endsWith(filter.host.slice(1))
      : host === filter.host;
    if (!matches) return false;
  }
  if (!pathMatches(filter, normalizedPath(url))) return false;
  if (filter.target === undefined) return true;
  const target = URL.parse(url.searchParams.get(filter.target.param) ?? "");
  return (
    target !== null &&
    filter.target.filters.some((inner) =>
      objectLinkFilterMatches(inner, target),
    )
  );
}

function pathMatches(filter: FilterFields, path: string): boolean {
  if (filter.path !== undefined) return path === filter.path;
  if (filter.pathPrefix !== undefined) {
    return path.startsWith(filter.pathPrefix);
  }
  if (filter.pathPattern !== undefined) {
    const pattern = filter.pathPattern.split("/");
    const segments = path.split("/");
    return (
      pattern.length === segments.length &&
      pattern.every((part, index) =>
        part === "*" ? segments[index] !== "" : part === segments[index],
      )
    );
  }
  return true;
}

export function objectLinkFilterSpecificity(
  filter: ObjectLinkFilter,
): number[] {
  const host = filter.host ?? "";
  const hostRank = !filter.host ? 0 : host.startsWith("*.") ? 1 : 2;
  if (filter.path !== undefined) {
    return [hostRank, host.length, 3, filter.path.length];
  }
  if (filter.pathPattern !== undefined) {
    const literals = filter.pathPattern
      .split("/")
      .filter((part) => part && part !== "*");
    return [hostRank, host.length, 2, literals.length];
  }
  if (filter.pathPrefix !== undefined) {
    return [hostRank, host.length, 1, filter.pathPrefix.length];
  }
  return [hostRank, host.length, 0, 0];
}

export type ObjectLinkPrefetchOutcome = "out_of_time";

export interface ObjectLinkContext extends PluginContext {
  egress: PluginEgress;
  imagePath(ref: string, version?: string): string;
  findPerson(account: {
    handle: string;
    provider: string;
  }): Promise<ObjectAnnotation | undefined>;
  viewer: User;
  viewerEgress: PluginEgress;
  viewerMcp: PluginViewerMcp;
  replaceSubjectId(subject: {
    from: string;
    kind: string;
    to: string;
    urlPrefix?: string;
  }): Promise<void>;
  prefetchOutcome?: ObjectLinkPrefetchOutcome;
  cacheOnly?: true;
}

export interface PluginObjectLinkDefinition {
  cacheCards?: true;
  cacheOnlyReads?: true;
  canView(ctx: ObjectLinkContext, url: URL): Promise<boolean>;
  filters: ObjectLinkFilter[];
  httpCache?: { staleIfError?: false; ttlMs: number };
  label?(url: URL): string | undefined;
  objectTypes: ObjectType[];
  prefetch?(
    ctx: ObjectLinkContext,
    urls: URL[],
  ): Promise<ReadonlyMap<string, ObjectLinkPrefetchOutcome> | void>;
  resolve(
    ctx: ObjectLinkContext,
    url: URL,
  ): Promise<ObjectAnnotation | undefined>;
  webPageFallback?: true;
  readTool?(object: ObjectAnnotation): string | undefined;
}
