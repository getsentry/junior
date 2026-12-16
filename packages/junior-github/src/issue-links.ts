import type {
  ObjectAnnotation,
  ObjectLinkContext,
  ObjectLinkPrefetchOutcome,
  PluginObjectLinkDefinition,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { githubObjectCard } from "./annotations.js";
import {
  DEFAULT_CODE_CHANGE_CATEGORIES,
  parseCodeChangeTitle,
  type CodeChangeCategory,
} from "./code-change-titles/parse.js";
import { parseReleaseCategories } from "./code-change-titles/release-config.js";
import {
  GITHUB_ISSUE_CACHE,
  githubObjectCacheOptions,
  githubIssueFieldsSchema,
  githubObjectCacheKey,
  githubPullRequestEntry,
  githubPullRequestFieldsSchema,
  withCachedMergeQueue,
  type GitHubIssueFields,
  type GitHubPullRequestFields,
} from "./object-cache.js";
import {
  githubObjectFacts,
  withGitHubPreviewImages,
  type CodeChangeFacts,
} from "./object-facts.js";
import { prefetchGitHubPullRequests } from "./pull-request-prefetch.js";
import { viewerCanSeeRepository } from "./repository-access.js";
import { githubApi, repoPath } from "./tool-support/github-api.js";

const OBJECT_CACHE_READS = { staleIfError: false, ttlMs: 0 } as const;

const RELEASE_CONFIG_TTL_MS = 60 * 60_000;

const contentsSchema = z.object({
  content: z.string(),
  encoding: z.literal("base64"),
});

const OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const REPO_PATTERN = /^[\w.-]{1,100}$/;
const NUMBER_PATTERN = /^[1-9]\d{0,9}$/;
const OUT_OF_TIME = new Error("The page read ran out of time for this card");

interface GitHubObjectLink {
  kind: "issue" | "pull_request";
  name: string;
  number: string;
  owner: string;
}

function parseLink(url: URL): GitHubObjectLink | undefined {
  const [owner = "", name = "", path, number = ""] = url.pathname
    .split("/")
    .filter(Boolean);
  if (
    !OWNER_PATTERN.test(owner) ||
    !REPO_PATTERN.test(name) ||
    !NUMBER_PATTERN.test(number)
  ) {
    return undefined;
  }
  return {
    kind: path === "pull" ? "pull_request" : "issue",
    name,
    number,
    owner,
  };
}

function htmlUrlLink(htmlUrl: string): GitHubObjectLink | undefined {
  const url = URL.parse(htmlUrl);
  return url?.host === "github.com" ? parseLink(url) : undefined;
}

function repoRef(htmlUrl: string, link: GitHubObjectLink): string {
  const { owner, name } = htmlUrlLink(htmlUrl) ?? link;
  return `${owner}/${name}`;
}

function issueCard(
  link: GitHubObjectLink,
  issue: GitHubIssueFields,
): ObjectAnnotation {
  return githubObjectCard({
    ...githubObjectFacts("task", issue),
    repo: repoRef(issue.html_url, link),
    number: issue.number,
    id: issue.id,
    title: issue.title,
    url: issue.html_url,
    objectType: "task",
    status: issue.state,
  });
}

const TITLE_PART_MAX_LENGTH = 160;

function withTitleParts(
  facts: CodeChangeFacts,
  titleParts: NonNullable<CodeChangeFacts["titleParts"]>,
): CodeChangeFacts {
  const { previewImageUrls = [], ...rest } = facts;
  return withGitHubPreviewImages({ ...rest, titleParts }, previewImageUrls);
}

function pullRequestCard(
  link: GitHubObjectLink,
  pull: GitHubPullRequestFields,
  categories: readonly CodeChangeCategory[] | undefined,
): ObjectAnnotation {
  const card = githubObjectFacts("code_change", pull);
  const parsed = categories && parseCodeChangeTitle(pull.title, categories);
  const titleParts =
    parsed &&
    (parsed.scope?.length ?? 0) <= TITLE_PART_MAX_LENGTH &&
    (parsed.type?.length ?? 0) <= TITLE_PART_MAX_LENGTH
      ? parsed
      : undefined;
  return githubObjectCard({
    ...card,
    ...(titleParts && card.facts?.type === "code_change"
      ? { facts: withTitleParts(card.facts, titleParts) }
      : undefined),
    repo: repoRef(pull.html_url, link),
    number: pull.number,
    id: pull.id,
    title: pull.title,
    url: pull.html_url,
    objectType: "code_change",
    status: pull.merged
      ? "merged"
      : pull.state !== "open"
        ? pull.state
        : pull.draft
          ? "draft"
          : pull.in_merge_queue
            ? "queued"
            : "open",
  });
}

function releaseConfigKey(link: Pick<GitHubObjectLink, "name" | "owner">) {
  return `release-config:${link.owner}/${link.name}`.toLowerCase();
}

async function readReleaseConfig(
  ctx: ObjectLinkContext,
  link: Pick<GitHubObjectLink, "name" | "owner">,
): Promise<string> {
  const load = async () => {
    const response = await githubApi(ctx.egress, {
      apiVersion: "2022-11-28",
      operation: "github.repository.release-config.get",
      path: `${repoPath(link)}/contents/.github/release.yml`,
    });
    if (response.status === 404) {
      return { value: "", ttlMs: RELEASE_CONFIG_TTL_MS };
    }
    const file = contentsSchema.safeParse(response.body);
    if (!response.ok || !file.success) {
      throw new Error(
        `GitHub release config read failed with HTTP ${response.status}`,
      );
    }
    return {
      value: Buffer.from(file.data.content, "base64").toString("utf8"),
      ttlMs: RELEASE_CONFIG_TTL_MS,
    };
  };
  if (ctx.cacheOnly || ctx.prefetchOutcome === "out_of_time") {
    const cached = await ctx.cache.get<string>(releaseConfigKey(link));
    if (cached === undefined) throw OUT_OF_TIME;
    return cached;
  }
  return await ctx.cache.getOrLoad<string>(releaseConfigKey(link), load);
}

async function readCategories(
  ctx: ObjectLinkContext,
  link: Pick<GitHubObjectLink, "name" | "owner">,
): Promise<readonly CodeChangeCategory[] | undefined> {
  try {
    const text = await readReleaseConfig(ctx, link);
    return text ? parseReleaseCategories(text) : DEFAULT_CODE_CHANGE_CATEGORIES;
  } catch (error) {
    if (error === OUT_OF_TIME) return undefined;
    ctx.log.warn("GitHub release config read failed", {
      error: error instanceof Error ? error.message : String(error),
      repository: `${link.owner}/${link.name}`,
    });
    return DEFAULT_CODE_CHANGE_CATEGORIES;
  }
}

async function readFields<T>(
  ctx: ObjectLinkContext,
  link: GitHubObjectLink,
  schema: z.ZodType<T>,
  entry: (
    value: T,
    cached: unknown,
  ) => { staleIfError: true; ttlMs: number; value: T },
): Promise<T | null> {
  const collection = link.kind === "issue" ? "issues" : "pulls";
  const key = githubObjectCacheKey(
    collection,
    `${link.owner}/${link.name}`,
    link.number,
  );
  const options = githubObjectCacheOptions(collection);
  const load = async () => {
    const response = await githubApi(ctx.egress, {
      followRedirects: true,
      operation: link.kind === "issue" ? "github.issue.get" : "github.pull.get",
      path: `${repoPath(link)}/${collection}/${link.number}`,
    });
    if (response.status === 404 || response.status === 410) {
      return { ...options, value: null };
    }
    if (!response.ok) {
      throw new Error(
        `GitHub ${link.kind} lookup failed with HTTP ${response.status}`,
      );
    }
    const cached =
      collection === "pulls"
        ? await ctx.cache.get(key, { stale: true })
        : undefined;
    return entry(schema.parse(response.body), cached);
  };
  if (
    ctx.cacheOnly ||
    (collection === "pulls" && ctx.prefetchOutcome === "out_of_time")
  ) {
    const stale = await ctx.cache.get(key, { stale: true });
    return schema.nullable().safeParse(stale).data ?? null;
  }
  const cached = schema
    .nullable()
    .safeParse(await ctx.cache.getOrLoad(key, load));
  if (cached.success) return cached.data;
  return await ctx.cache.getOrLoad(key, load, { refresh: true });
}

async function readObject(
  ctx: ObjectLinkContext,
  link: GitHubObjectLink,
): Promise<ObjectAnnotation | null> {
  if (link.kind === "pull_request") {
    const pull = await readFields(
      ctx,
      link,
      githubPullRequestFieldsSchema,
      (fields, cached) =>
        githubPullRequestEntry(withCachedMergeQueue(fields, cached)),
    );
    return (
      pull &&
      pullRequestCard(
        link,
        pull,
        await readCategories(ctx, htmlUrlLink(pull.html_url) ?? link),
      )
    );
  }
  const issue = await readFields(
    ctx,
    link,
    githubIssueFieldsSchema,
    (value) => ({ ...GITHUB_ISSUE_CACHE, value }),
  );
  if (!issue) {
    return ctx.cacheOnly
      ? await readObject(ctx, { ...link, kind: "pull_request" })
      : null;
  }
  return issue.pull_request === undefined
    ? issueCard(link, issue)
    : await readObject(ctx, { ...link, kind: "pull_request" });
}

async function canViewLink(ctx: ObjectLinkContext, url: URL): Promise<boolean> {
  const link = parseLink(url);
  if (!link) return false;
  if (ctx.cacheOnly) return true;
  if (!(await viewerCanSeeRepository(ctx, link))) return false;
  const card = await readObject(ctx, link);
  if (!card) return true;
  const source = card.url ? htmlUrlLink(card.url) : undefined;
  return Boolean(source && (await viewerCanSeeRepository(ctx, source)));
}

function linkLabel(url: URL): string | undefined {
  const link = parseLink(url);
  return link ? `${link.owner}/${link.name}#${link.number}` : undefined;
}

async function resolveLink(
  ctx: ObjectLinkContext,
  url: URL,
): Promise<ObjectAnnotation | undefined> {
  const link = parseLink(url);
  return (link && (await readObject(ctx, link))) ?? undefined;
}

export const githubIssueLinks: PluginObjectLinkDefinition = {
  cacheOnlyReads: true,
  canView: canViewLink,
  filters: [{ host: "github.com", pathPattern: "/*/*/issues/*" }],
  httpCache: OBJECT_CACHE_READS,
  label: linkLabel,
  objectTypes: ["task", "code_change"],
  prefetch: prefetchIssueLinks,
  readTool: (object) =>
    object.objectType === "code_change"
      ? "github_getPullRequest"
      : "github_getIssue",
  resolve: resolveLink,
  webPageFallback: true,
};

async function readCachedLinks(ctx: ObjectLinkContext, urls: URL[]) {
  const keys = new Set<string>();
  for (const url of urls) {
    const link = parseLink(url);
    if (!link) continue;
    const repo = `${link.owner}/${link.name}`;
    keys.add(githubObjectCacheKey("pulls", repo, link.number));
    if (link.kind === "issue") {
      keys.add(githubObjectCacheKey("issues", repo, link.number));
    }
    keys.add(releaseConfigKey(link));
  }
  await ctx.cache.getMany([...keys]);
}

async function prefetchIssueLinks(
  ctx: ObjectLinkContext,
  urls: URL[],
): Promise<void> {
  if (ctx.cacheOnly) await readCachedLinks(ctx, urls);
}

async function prefetchLinks(
  ctx: ObjectLinkContext,
  urls: URL[],
): Promise<Map<string, ObjectLinkPrefetchOutcome>> {
  if (ctx.cacheOnly) {
    await readCachedLinks(ctx, urls);
    return new Map();
  }
  const hrefs = new Map<string, string[]>();
  const refs = urls.flatMap((url) => {
    const link = parseLink(url);
    if (link?.kind !== "pull_request") return [];
    const key = `${link.owner}/${link.name}#${link.number}`;
    const known = hrefs.get(key);
    if (known) {
      known.push(url.href);
      return [];
    }
    hrefs.set(key, [url.href]);
    return [
      { name: link.name, number: Number(link.number), owner: link.owner },
    ];
  });
  const outOfTime = await prefetchGitHubPullRequests(ctx, refs);
  return new Map(
    outOfTime.flatMap((ref) =>
      (hrefs.get(`${ref.owner}/${ref.name}#${ref.number}`) ?? []).map(
        (href) => [href, "out_of_time" as const] as const,
      ),
    ),
  );
}

export const githubPullRequestLinks: PluginObjectLinkDefinition = {
  cacheOnlyReads: true,
  canView: canViewLink,
  filters: [{ host: "github.com", pathPattern: "/*/*/pull/*" }],
  httpCache: OBJECT_CACHE_READS,
  label: linkLabel,
  objectTypes: ["code_change"],
  prefetch: prefetchLinks,
  readTool: () => "github_getPullRequest",
  resolve: resolveLink,
  webPageFallback: true,
};
