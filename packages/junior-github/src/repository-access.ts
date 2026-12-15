import type {
  PluginCache,
  PluginEgress,
  PluginLogger,
  User,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { GITHUB_ACCESS_DENIED_MESSAGE } from "./egress-policy.js";
import { linkedGitHubLogin } from "./tool-support/attribution.js";
import { githubApi, repoPath } from "./tool-support/github-api.js";

const ACCESS_TTL_MS = 10 * 60 * 1000;
const permissionSchema = z.object({ permission: z.string().min(1) });
const errorMessageSchema = z.object({ message: z.string() });

class AccessReadFailed extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`GitHub repository permission read failed with HTTP ${status}`);
    this.status = status;
  }
}

async function readRepositoryAccess(
  ctx: { cache: PluginCache; egress: PluginEgress },
  repository: { name: string; owner: string },
  login: string,
): Promise<boolean> {
  return await ctx.cache.getOrLoad(
    `repository-access:${repository.owner}/${repository.name}:${login}`.toLowerCase(),
    async () => {
      const response = await githubApi(ctx.egress, {
        operation: "github.repository.collaborator-permission.get",
        path: `${repoPath(repository)}/collaborators/${encodeURIComponent(login)}/permission`,
      });
      const deniedApp =
        response.status === 403 &&
        errorMessageSchema.safeParse(response.body).data?.message ===
          GITHUB_ACCESS_DENIED_MESSAGE;
      if (!response.ok && response.status !== 404 && !deniedApp) {
        throw new AccessReadFailed(response.status);
      }
      const parsed = response.ok
        ? permissionSchema.safeParse(response.body)
        : undefined;
      return {
        value: parsed?.success === true && parsed.data.permission !== "none",
        ttlMs: ACCESS_TTL_MS,
      };
    },
  );
}

export async function viewerCanSeeRepository(
  ctx: {
    cache: PluginCache;
    egress: PluginEgress;
    log: PluginLogger;
    viewer: User;
  },
  repository: { name: string; owner: string },
): Promise<boolean> {
  const login = linkedGitHubLogin(ctx.viewer);
  if (!login) return false;
  try {
    return await readRepositoryAccess(ctx, repository, login);
  } catch (error) {
    if (!(error instanceof AccessReadFailed)) throw error;
    ctx.log.warn("github.repository_access.read_failed", {
      "http.response.status_code": error.status,
    });
    return false;
  }
}
