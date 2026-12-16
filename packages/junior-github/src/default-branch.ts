import {
  CACHE_LOAD_TIMEOUT_MS,
  type PluginCache,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  githubRequest,
  issueInstallationToken,
  type GitHubRepository,
} from "./credential-support.js";
import type { GitHubInstallationEnv } from "./webhooks/installation-requests.js";

const DEFAULT_BRANCH_TTL_MS = 10 * 60 * 1000;

const repositorySchema = z.object({ default_branch: z.string().min(1) });

export async function loadDefaultBranch(
  env: GitHubInstallationEnv,
  cache: PluginCache,
  repository: GitHubRepository,
): Promise<string> {
  const { owner, name } = repository;
  return await cache.getOrLoad(
    `default-branch:${owner}/${name}`.toLowerCase(),
    async () => {
      const signal = AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS);
      const token = await issueInstallationToken({
        ...env,
        permissions: { metadata: "read" },
        repositories: [name],
        signal,
      });
      const response = repositorySchema.parse(
        await githubRequest(
          "https://api.github.com",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
          { signal, token: token.token },
        ),
      );
      return { value: response.default_branch, ttlMs: DEFAULT_BRANCH_TTL_MS };
    },
  );
}
