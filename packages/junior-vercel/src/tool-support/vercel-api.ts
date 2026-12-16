import {
  PluginToolInputError,
  pluginToolOutputSchema,
  type AnnotatedObject,
  type PluginEgress,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { VERCEL_SUBJECT_KINDS } from "../inbox-subjects.js";

export const nonEmptyText = z.string().trim().min(1);
export const teamSchema = nonEmptyText
  .describe(
    "Vercel team slug or team_ ID. Omit for the token's default account.",
  )
  .optional();
export const deploymentIdSchema = z
  .string()
  .regex(/^dpl_[a-zA-Z0-9]+$/)
  .describe("Exact Vercel deployment ID, not an alias.");
export const aliasNameSchema = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/)
  .describe("Alias hostname without a scheme or path.");
const deploymentSchema = z.object({
  id: nonEmptyText,
  url: nonEmptyText,
  inspectorUrl: nonEmptyText.nullable().optional(),
  readyState: nonEmptyText,
  target: z.string().nullable().optional(),
  projectId: nonEmptyText.optional(),
  gitSource: z
    .object({ sha: nonEmptyText.optional(), ref: nonEmptyText.optional() })
    .nullable()
    .optional(),
});
export const deploymentOutputSchema = pluginToolOutputSchema.extend({
  target: z.literal("deployment"),
  deployment_id: nonEmptyText,
  url: nonEmptyText,
  inspector_url: nonEmptyText
    .optional()
    .describe("The deployment's page in the Vercel dashboard."),
  state: nonEmptyText,
  deployment_target: z.string().nullable(),
  project_id: nonEmptyText.nullable(),
  commit_sha: nonEmptyText.nullable(),
  ref: nonEmptyText.nullable(),
});
const aliasSchema = z.object({
  alias: nonEmptyText,
  deploymentId: nonEmptyText.nullable(),
  redirect: nonEmptyText.nullable().optional(),
});
export const aliasOutputSchema = pluginToolOutputSchema.extend({
  target: z.literal("alias"),
  alias: nonEmptyText,
  url: nonEmptyText,
  deployment_id: nonEmptyText.nullable(),
  redirect: nonEmptyText.nullable(),
});

export function deploymentResult(
  data: unknown,
  action?: AnnotatedObject["action"],
) {
  const value = deploymentSchema.parse(data);
  const annotation: AnnotatedObject | undefined = action && {
    action,
    kind: "object",
    objectType: "deployment",
    key: value.id,
    subject: { id: value.id, kind: VERCEL_SUBJECT_KINDS.deployment },
    title: value.url.slice(0, 512),
    url: `https://${value.url}`,
  };
  return {
    target: "deployment" as const,
    deployment_id: value.id,
    url: `https://${value.url}`,
    ...(value.inspectorUrl ? { inspector_url: value.inspectorUrl } : undefined),
    state: value.readyState,
    deployment_target: value.target ?? null,
    project_id: value.projectId ?? null,
    commit_sha: value.gitSource?.sha ?? null,
    ref: value.gitSource?.ref ?? null,
    ...(annotation ? { objectAnnotations: [annotation] } : undefined),
  };
}

export async function vercelRequest(
  egress: PluginEgress,
  operation: string,
  path: string,
  scope?: string,
  method = "GET",
  body?: unknown,
): Promise<unknown> {
  const url = new URL(path, "https://api.vercel.com");
  if (scope)
    url.searchParams.set(scope.startsWith("team_") ? "teamId" : "slug", scope);
  const init: RequestInit = {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const response = await egress.fetch({
    provider: "vercel",
    operation,
    request: new Request(url, init),
  });
  if (!response.ok) {
    const message = `${operation} failed with HTTP ${response.status}`;
    if (response.status === 400 || response.status === 404)
      throw new PluginToolInputError(
        `${message}. Check the ids and names in the arguments.`,
      );
    throw new Error(message);
  }
  if (response.status === 204) return undefined;
  return response.json();
}

export async function inspectAlias(
  egress: PluginEgress,
  alias: string,
  scope?: string,
) {
  const result = aliasSchema.parse(
    await vercelRequest(
      egress,
      "vercel.alias.get",
      `/v4/aliases/${encodeURIComponent(alias)}`,
      scope,
    ),
  );
  return {
    target: "alias" as const,
    alias: result.alias,
    url: `https://${result.alias}`,
    deployment_id: result.deploymentId,
    redirect: result.redirect ?? null,
  };
}
