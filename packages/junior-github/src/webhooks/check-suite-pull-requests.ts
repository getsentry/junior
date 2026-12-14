/**
 * Pull request values that check suite events need for match filters. A
 * check suite payload has no draft state or author, so they come from the
 * cached pull request entry or the pull request API.
 */
import pLimit from "p-limit";
import type { PluginCache, PluginLogger } from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  githubRequest,
  issueInstallationToken,
} from "../credential-support.js";
import type { GitHubResponses } from "../installation-http-cache.js";
import type { InstallationTokens } from "../installation-tokens.js";
import {
  githubObjectCacheKey,
  type GitHubPullRequestFields,
} from "../object-cache.js";
import { logFailOpenFailure } from "./fail-open-log.js";

// Pull requests that one check suite delivery loads at once.
const PULL_REQUEST_LOAD_CONCURRENCY = 5;

/** Match keys that need a pull request API load on check suite events. */
export const CHECK_SUITE_PULL_REQUEST_MATCH_KEYS = new Set([
  "isDraft",
  "openerEmail",
  "openerRole",
  "openerUsername",
]);

/** Pull request values filled in when a match filter needs them. */
export type GitHubCheckSuitePullRequestFacts = {
  openerEmail?: string;
  openerUsername?: string;
  isDraft?: boolean;
};

/**
 * The pull request values that active match filters need: only `draft`,
 * which the cached pull request entry can hold, or `all`. Undefined when no
 * filter needs one.
 */
export function checkSuitePullRequestFactsNeed(
  matchKeys: Iterable<string>,
): "all" | "draft" | undefined {
  let need: "draft" | undefined;
  for (const key of matchKeys) {
    if (key === "isDraft") need = "draft";
    else if (CHECK_SUITE_PULL_REQUEST_MATCH_KEYS.has(key)) return "all";
  }
  return need;
}

/** True when a GitHub API call failed with HTTP 404. */
function isGitHubNotFoundError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === "GitHubRequestError" &&
    "status" in error &&
    error.status === 404
  );
}

// Each field is optional on its own: a wrong field drops only that fact.
const pullRequestFactsResponseSchema = z.object({
  draft: z.boolean().optional().catch(undefined),
  user: z
    .object({
      email: z.string().optional().catch(undefined),
      login: z.string().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});

function pullRequestFactsFromResponse(
  value: unknown,
): GitHubCheckSuitePullRequestFacts | undefined {
  const parsed = pullRequestFactsResponseSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { draft, user } = parsed.data;
  const facts: GitHubCheckSuitePullRequestFacts = {};
  if (draft !== undefined) facts.isDraft = draft;
  const username = user?.login?.trim();
  if (username) facts.openerUsername = username;
  const email = user?.email?.trim();
  if (email) facts.openerEmail = email;
  return Object.keys(facts).length > 0 ? facts : undefined;
}

/**
 * Draft state of each pull request from its fresh cache entry. Every
 * `pull_request` webhook writes the entry (`webhooks/object-cache.ts`), so
 * only a pull request with no entry needs an API read. The entry TTL
 * bounds a value that a missed webhook left stale.
 */
async function cachedDraftFacts(
  cache: PluginCache,
  repositoryFullName: string,
  numbers: number[],
): Promise<Record<number, GitHubCheckSuitePullRequestFacts>> {
  const entries = await cache.getMany<GitHubPullRequestFields | null>(
    numbers.map((number) =>
      githubObjectCacheKey("pulls", repositoryFullName, number),
    ),
  );
  const facts: Record<number, GitHubCheckSuitePullRequestFacts> = {};
  for (const [index, number] of numbers.entries()) {
    const draft = entries[index]?.draft;
    if (typeof draft === "boolean") facts[number] = { isDraft: draft };
  }
  return facts;
}

/**
 * Load the match values of the check suite's pull requests. With `draft`,
 * the cached entries answer first, and only the rest read GitHub.
 */
export async function loadCheckSuitePullRequestFacts(args: {
  appIdEnv: string;
  cache: PluginCache;
  checkSuiteId: number;
  installationIdEnv: string;
  log?: Pick<PluginLogger, "error" | "warn"> | undefined;
  need: "all" | "draft";
  owner: string;
  privateKeyEnv: string;
  pullRequestNumbers: number[];
  repoName: string;
  repositoryFullName: string;
  responses?: GitHubResponses | undefined;
  tokens?: InstallationTokens | undefined;
}): Promise<Record<number, GitHubCheckSuitePullRequestFacts>> {
  const facts =
    args.need === "draft"
      ? await cachedDraftFacts(
          args.cache,
          args.repositoryFullName,
          args.pullRequestNumbers,
        )
      : {};
  const unknown = args.pullRequestNumbers.filter(
    (number) => !(number in facts),
  );
  if (unknown.length === 0) return facts;
  const repository = `${args.owner}/${args.repoName}`;
  try {
    const token = await issueInstallationToken({
      appIdEnv: args.appIdEnv,
      installationIdEnv: args.installationIdEnv,
      permissions: { pull_requests: "read" },
      privateKeyEnv: args.privateKeyEnv,
      repositories: [args.repoName],
      tokens: args.tokens,
    });
    const loaded = await pLimit(PULL_REQUEST_LOAD_CONCURRENCY).map(
      unknown,
      async (number) => {
        try {
          const response = await githubRequest(
            "https://api.github.com",
            `/repos/${encodeURIComponent(args.owner)}/${encodeURIComponent(args.repoName)}/pulls/${number}`,
            { responses: args.responses, token: token.token },
          );
          const loadedFacts = pullRequestFactsFromResponse(response);
          return loadedFacts ? ([number, loadedFacts] as const) : undefined;
        } catch (error) {
          // 404 is expected when the suite lists a stale PR number.
          if (!isGitHubNotFoundError(error)) {
            logFailOpenFailure(
              args.log,
              "GitHub pull request data load failed",
              error,
              { pullRequest: number, repository },
            );
          }
          return undefined;
        }
      },
    );
    for (const entry of loaded) {
      if (entry) facts[entry[0]] = entry[1];
    }
  } catch (error) {
    logFailOpenFailure(
      args.log,
      "GitHub check suite pull request data load failed",
      error,
      { checkSuiteId: args.checkSuiteId, repository },
    );
  }
  return facts;
}
