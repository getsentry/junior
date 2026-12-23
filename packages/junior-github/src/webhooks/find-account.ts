import {
  CACHE_LOAD_TIMEOUT_MS,
  type FindAccountHookContext,
  type PluginProviderAccount,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  GitHubRequestError,
  issueInstallationToken,
  loadInstallationOwner,
} from "../credential-support.js";
import { VERIFIED_DOMAIN_EMAILS } from "../graphql-documents.js";
import { githubGraphqlRequest } from "./graphql-request.js";
import type { GitHubInstallationEnv } from "./installation-requests.js";

const FOUND_TTL_MS = 60 * 60 * 1000;
const MISSING_TTL_MS = 5 * 60 * 1000;
const OWNER_TTL_MS = 24 * 60 * 60 * 1000;

const verifiedEmailsSchema = z.object({
  data: z.object({
    user: z
      .object({
        databaseId: z.number(),
        login: z.string(),
        organizationVerifiedDomainEmails: z.array(z.string()).nullable(),
      })
      .nullable(),
  }),
  errors: z
    .array(z.object({ message: z.string(), type: z.string().optional() }))
    .optional(),
});

function lacksMembersPermission(error: unknown): boolean {
  return (
    error instanceof GitHubRequestError &&
    (error.status === 403 || error.status === 422)
  );
}

async function readAccount(
  env: GitHubInstallationEnv,
  ctx: FindAccountHookContext,
  organization: string,
): Promise<PluginProviderAccount | undefined> {
  const noPermission = () => {
    ctx.log.warn("github.find_account.members_permission_missing", {
      "app.github.organization": organization,
    });
    return undefined;
  };
  const signal = AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS);
  let token: string;
  try {
    ({ token } = await issueInstallationToken({
      ...env,
      permissions: { members: "read" },
      signal,
    }));
  } catch (error) {
    if (lacksMembersPermission(error)) return noPermission();
    throw error;
  }
  const { data, errors } = verifiedEmailsSchema.parse(
    await githubGraphqlRequest({
      body: {
        ...VERIFIED_DOMAIN_EMAILS,
        variables: { login: ctx.handle, organization },
      },
      signal,
      token,
    }),
  );
  if (errors?.some((error) => error.type === "FORBIDDEN")) {
    return noPermission();
  }
  if (errors?.some((error) => error.type !== "NOT_FOUND")) {
    throw new Error(
      `GitHub account lookup failed: ${errors.map((error) => error.message).join("; ")}`,
    );
  }
  return data.user
    ? {
        id: String(data.user.databaseId),
        handle: data.user.login,
        verifiedEmails: data.user.organizationVerifiedDomainEmails ?? [],
      }
    : undefined;
}

export async function findGitHubAccount(
  env: GitHubInstallationEnv,
  ctx: FindAccountHookContext,
): Promise<PluginProviderAccount | undefined> {
  const organization = await ctx.cache.getOrLoad(
    `installation-organization:${process.env[env.installationIdEnv]}`,
    async () => {
      const owner = await loadInstallationOwner(env);
      return {
        value: owner.type === "Organization" ? owner.login : null,
        ttlMs: OWNER_TTL_MS,
      };
    },
  );
  if (!organization) return undefined;
  const account = await ctx.cache.getOrLoad(
    `account:${organization.toLowerCase()}:${ctx.handle.toLowerCase()}`,
    async () => {
      const value = (await readAccount(env, ctx, organization)) ?? null;
      return {
        value,
        ttlMs: value?.verifiedEmails?.length ? FOUND_TTL_MS : MISSING_TTL_MS,
      };
    },
  );
  return account ?? undefined;
}
