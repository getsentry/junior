import type { Audience, GuardianContext } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { githubApi, repoPath } from "./tool-support/github-api.js";

const VISIBILITY_TTL_MS = 10 * 60 * 1000;

const repositorySchema = z.object({
  private: z.boolean(),
  visibility: z.string().optional(),
});

export async function repositoryAudience(
  ctx: GuardianContext,
  repository: { name: string; owner: string },
): Promise<Audience | undefined> {
  try {
    return await ctx.cache.getOrLoad(
      `repository-audience:${repository.owner}/${repository.name}`.toLowerCase(),
      async () => {
        const response = await githubApi(ctx.egress, {
          operation: "github.repository.get",
          path: repoPath(repository),
        });
        if (!response.ok) {
          throw new Error(
            `GitHub repository read failed with HTTP ${response.status}`,
          );
        }
        const repo = repositorySchema.parse(response.body);
        const audience: Audience =
          repo.private || repo.visibility === "internal" ? "internal" : "world";
        return { value: audience, ttlMs: VISIBILITY_TTL_MS };
      },
    );
  } catch {
    return undefined;
  }
}
