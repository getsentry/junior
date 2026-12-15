import {
  type PluginEgress,
  PluginToolInputError,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

const GITHUB_API_BASE = "https://api.github.com";
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 307, 308]);

export interface GitHubApiResponse {
  body: unknown;
  ok: boolean;
  status: number;
}

export async function githubApi(
  egress: PluginEgress,
  input: {
    apiVersion?: string;
    body?: unknown;
    followRedirects?: boolean;
    method?: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
    operation: string;
    path: string;
    signal?: AbortSignal;
  },
): Promise<GitHubApiResponse> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": input.apiVersion ?? "2022-11-28",
  };
  if (input.body !== undefined) headers["Content-Type"] = "application/json";
  const method = input.method ?? "GET";
  let url = `${GITHUB_API_BASE}${input.path}`;
  let response: Response;
  const follow = input.followRedirects === true && method === "GET";
  for (let hop = 0; ; hop++) {
    // oxlint-disable-next-line no-await-in-loop -- Each redirect hop needs the location from the hop before.
    response = await egress.fetch({
      provider: "github",
      operation: input.operation,
      request: new Request(url, {
        method,
        headers,
        signal: input.signal ?? null,
        ...(input.body !== undefined
          ? { body: JSON.stringify(input.body) }
          : undefined),
      }),
    });
    const next = follow ? redirectTarget(response, url) : undefined;
    if (!next || hop >= MAX_REDIRECTS) break;
    // oxlint-disable-next-line no-await-in-loop -- Each redirect hop needs the location from the hop before.
    await response.body?.cancel();
    url = next;
  }
  return {
    body: await readBody(response),
    ok: response.ok,
    status: response.status,
  };
}

function redirectTarget(response: Response, from: string): string | undefined {
  if (!REDIRECT_STATUSES.has(response.status)) return undefined;
  const location = response.headers.get("location");
  if (!location) return undefined;
  const target = new URL(location, from);
  return target.origin === GITHUB_API_BASE ? target.href : undefined;
}

export async function githubAttachmentLocation(
  egress: PluginEgress,
  url: string,
): Promise<string | undefined> {
  const response = await egress.fetch({
    provider: "github",
    operation: "github.attachment.get",
    request: new Request(url, { redirect: "manual" }),
  });
  await response.body?.cancel();
  const location = REDIRECT_STATUSES.has(response.status)
    ? response.headers.get("location")
    : null;
  return location ? new URL(location, url).href : undefined;
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function repoPath(repo: { name: string; owner: string }): string {
  return `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
}

export function parseRepo(value: string): {
  name: string;
  owner: string;
  ref: string;
} {
  const parts = value.split("/").map((part) => part.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new PluginToolInputError('repo must use "owner/name" format');
  }
  return { owner: parts[0], name: parts[1], ref: `${parts[0]}/${parts[1]}` };
}

const githubErrorBodySchema = z.object({
  errors: z.unknown().optional(),
  message: z.unknown().optional(),
});
const githubErrorEntrySchema = z.object({
  code: z.unknown().optional(),
  field: z.unknown().optional(),
  message: z.unknown().optional(),
  resource: z.unknown().optional(),
});
const GITHUB_ERROR_DETAIL_FIELDS: readonly (keyof z.infer<
  typeof githubErrorEntrySchema
>)[] = ["resource", "field", "code", "message"];

export function githubErrorMessage(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  const parsed = githubErrorBodySchema.safeParse(value);
  if (!parsed.success) return "GitHub request failed";
  const body = parsed.data;
  const errors = Array.isArray(body["errors"])
    ? body["errors"].flatMap((entry) => {
        const error = githubErrorEntrySchema.safeParse(entry);
        return error.success ? [error.data] : [];
      })
    : [];
  if (typeof body["message"] === "string" && body["message"].trim()) {
    const details = errors
      .map((error) =>
        GITHUB_ERROR_DETAIL_FIELDS.map((name) => {
          const value = error[name];
          return typeof value === "string" && value.trim()
            ? `${name}=${value.trim()}`
            : undefined;
        })
          .filter(Boolean)
          .join(" "),
      )
      .filter(Boolean)
      .join("; ");
    const message = body["message"].trim();
    return details ? `${message}: ${details}` : message;
  }
  const graphqlMessages = errors
    .map((error) => error["message"])
    .filter((message) => typeof message === "string" && message.trim());
  return graphqlMessages.length
    ? graphqlMessages.join("; ")
    : "GitHub request failed";
}
