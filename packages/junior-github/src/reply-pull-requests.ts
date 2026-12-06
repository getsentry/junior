/**
 * The pull requests that reply text references, from the object cache.
 * GitHub webhooks and card reads keep a `pulls` entry for each pull request
 * that Junior saw, so a reply can link `/pull/N` without a GitHub call.
 */
import type { PluginCache } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { githubObjectCacheKey } from "./object-cache.js";
import { linkifyGitHubReferences } from "./reply-markdown.js";

// A reply names a few objects. Each one more is one more cache key to read
// before the reply posts.
const MAX_REFERENCES = 50;

const factsSchema = z.array(z.string());

/** Read the cache keys of the pull requests that `text` references. */
export async function readReplyPullRequests(
  cache: PluginCache,
  text: string,
  config: Record<string, string>,
): Promise<string[]> {
  const keys = new Set<string>();
  // The rewrite asks about each issue reference, with the repository that
  // it resolved, so the keys match what `formatMarkdown` asks about later.
  linkifyGitHubReferences(text, {
    config,
    pullRequest(repo, issue) {
      keys.add(githubObjectCacheKey("pulls", repo, issue));
      return false;
    },
  });
  const candidates = [...keys].slice(0, MAX_REFERENCES);
  if (candidates.length === 0) return [];
  const entries = await cache.getMany(candidates, { stale: true });
  // A `null` entry is a number that has no pull request.
  return candidates.filter((_, index) => entries[index] != null);
}

/** Answer whether the facts of `readReplyPullRequests` name a pull request. */
export function replyPullRequestLookup(
  facts: unknown,
): (repo: string, issue: string) => boolean {
  const keys = new Set(factsSchema.safeParse(facts).data);
  return (repo, issue) => keys.has(githubObjectCacheKey("pulls", repo, issue));
}
