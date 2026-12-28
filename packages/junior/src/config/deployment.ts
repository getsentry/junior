import * as z from "zod";
import { toOptionalTrimmed } from "@/config/optional-string";
import type { Env } from "@/config/fields";

const DEFAULT_TIMEZONE = "America/Los_Angeles";

export const deploymentSchema = z
  .strictObject({
    configuredBaseUrl: z.string().optional(),
    commitSha: z.string().optional(),
    id: z.string().optional(),
    vercelProductionUrl: z.string().optional(),
    vercelUrl: z.string().optional(),
    timezone: z.string().default(DEFAULT_TIMEZONE),
    sentryOrgSlug: z.string().optional(),
  })
  .prefault({});

function withHttps(host: string): string {
  return host.startsWith("https://") || host.startsWith("http://")
    ? host
    : `https://${host}`;
}

export function readDeploymentEnv(env: Env) {
  return {
    configuredBaseUrl: toOptionalTrimmed(env["JUNIOR_BASE_URL"]),
    commitSha: toOptionalTrimmed(env["VERCEL_GIT_COMMIT_SHA"]),
    id: toOptionalTrimmed(env["VERCEL_DEPLOYMENT_ID"]),
    vercelProductionUrl: toOptionalTrimmed(
      env["VERCEL_PROJECT_PRODUCTION_URL"],
    ),
    vercelUrl: toOptionalTrimmed(env["VERCEL_URL"]),
    timezone: toOptionalTrimmed(env["JUNIOR_TIMEZONE"]),
    sentryOrgSlug: toOptionalTrimmed(env["SENTRY_ORG_SLUG"]),
  };
}

export function deriveDeployment(
  deployment: z.output<typeof deploymentSchema>,
) {
  const vercelUrl = deployment.vercelProductionUrl ?? deployment.vercelUrl;
  return {
    baseUrl:
      deployment.configuredBaseUrl ??
      (vercelUrl ? withHttps(vercelUrl) : undefined),
    configuredBaseUrl: deployment.configuredBaseUrl,
    commitSha: deployment.commitSha,
    id: deployment.id,
    timezone: deployment.timezone,
    sentryOrgSlug: deployment.sentryOrgSlug,
  };
}
