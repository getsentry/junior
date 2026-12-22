import * as z from "zod";
import {
  PluginToolInputError,
  type Actor,
  type PluginEgress,
  type PluginLogger,
  type PluginWorkOwner,
  type Source,
  type User,
} from "@sentry/junior-plugin-api";
import { githubApi, githubErrorMessage } from "./github-api.js";

export const GITHUB_REQUEST_ATTRIBUTION_START =
  "<!-- junior-request-attribution:start -->";
export const GITHUB_REQUEST_ATTRIBUTION_END =
  "<!-- junior-request-attribution:end -->";

const SLACK_USER_ID_DISPLAY_PATTERN = /^[UW][A-Z0-9]{5,}$/;
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

export function parseGitHubLogin(
  value: string | undefined,
): string | undefined {
  const login = value?.trim().replace(/^@/, "");
  return login && GITHUB_LOGIN_PATTERN.test(login) ? login : undefined;
}

export function linkedGitHubLogin(user: User | undefined): string | undefined {
  return parseGitHubLogin(
    user?.identities.find((identity) => identity.provider === "github")?.handle,
  );
}

function cleanDisplayValue(
  value: string | undefined,
  userId?: string,
): string | undefined {
  const cleaned = value?.replace(/[\r\n<>]/g, " ").trim();
  if (!cleaned) {
    return undefined;
  }
  if (cleaned.toLowerCase() === "unknown") {
    return undefined;
  }
  if (userId && cleaned === userId) {
    return undefined;
  }
  if (SLACK_USER_ID_DISPLAY_PATTERN.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export function startedByPerson(ctx: {
  actor?: Actor | undefined;
  source?: Source | undefined;
}): boolean {
  return !!ctx.actor && ctx.actor.platform === ctx.source?.kind;
}

function requesterLabel(
  owner: PluginWorkOwner | undefined,
): string | undefined {
  if (!owner) return undefined;
  if (owner.kind === "system") {
    const record = `${owner.name} \`${owner.id}\``;
    const label = owner.url ? `[${record}](${owner.url})` : record;
    return owner.runId ? `${label} · Run ID \`${owner.runId}\`` : label;
  }
  const { actor, identity, user } = owner;
  const login = linkedGitHubLogin(user);
  if (login) {
    return `@${login}`;
  }

  const userId = actor?.userId;
  const display =
    cleanDisplayValue(user?.displayName, userId) ??
    cleanDisplayValue(identity?.displayName, userId) ??
    cleanDisplayValue(identity?.handle, userId) ??
    cleanDisplayValue(actor?.fullName, userId) ??
    cleanDisplayValue(actor?.userName, userId);
  return display ? `**${display.replaceAll("*", "\\*")}**` : undefined;
}

function parseExistingLabels(blockContents: string): string[] {
  const trimmed = blockContents.trim().replace(/\.$/, "");
  if (!trimmed) {
    return [];
  }
  const withoutLeadIn = trimmed.replace(/^(?:Requested by|via)\s+/i, "");
  return withoutLeadIn
    .split(/,\s*(?=\*\*|@|\[?[a-z][a-z ]* `|via\s)/i)
    .map((entry) => entry.trim().replace(/^via\s+/i, ""))
    .filter(Boolean);
}

function formatAttributionBlock(labels: string[]): string {
  return `${GITHUB_REQUEST_ATTRIBUTION_START}\nvia ${labels.join(", ")}.\n${GITHUB_REQUEST_ATTRIBUTION_END}`;
}

const ATTRIBUTION_BLOCK = new RegExp(
  `${GITHUB_REQUEST_ATTRIBUTION_START}([\\s\\S]*?)${GITHUB_REQUEST_ATTRIBUTION_END}`,
);

function blockLabels(body: string | undefined): string[] {
  const contents = body?.match(ATTRIBUTION_BLOCK)?.[1];
  return contents === undefined ? [] : parseExistingLabels(contents);
}

function applyAttribution(
  body: string,
  label: string | undefined,
  currentBody: string | undefined,
): string {
  const normalizedBody = body.trimEnd();
  const labels = [
    ...new Set([
      ...blockLabels(currentBody),
      ...blockLabels(normalizedBody),
      ...(label ? [label] : []),
    ]),
  ];
  const attribution = labels.length
    ? formatAttributionBlock(labels)
    : undefined;
  if (ATTRIBUTION_BLOCK.test(normalizedBody)) {
    return attribution
      ? normalizedBody.replace(ATTRIBUTION_BLOCK, attribution)
      : normalizedBody.replace(ATTRIBUTION_BLOCK, "").trimEnd();
  }
  if (!attribution) {
    return normalizedBody;
  }
  return normalizedBody ? `${normalizedBody}\n\n${attribution}` : attribution;
}

export async function readGitHubBody(
  egress: PluginEgress,
  input: { operation: string; path: string },
): Promise<string | undefined> {
  const response = await githubApi(egress, input);
  if (!response.ok) {
    throw new Error(
      `GitHub read before update failed with HTTP ${response.status}: ${githubErrorMessage(response.body)}`,
    );
  }
  return (
    z.object({ body: z.string().nullable().optional() }).parse(response.body)
      .body ?? undefined
  );
}

export async function resolveGitHubRequester(ctx: {
  actor?: Actor | undefined;
  log: PluginLogger;
  resolveWorkOwner(): Promise<PluginWorkOwner | undefined>;
}): Promise<PluginWorkOwner | undefined> {
  try {
    return await ctx.resolveWorkOwner();
  } catch (error) {
    const { actor } = ctx;
    if (!actor || actor.platform === "system") throw error;
    ctx.log.warn("github.requester.resolve_work_owner.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return { kind: "person", actor };
  }
}

export async function resolveGitHubReplyRequester(
  ctx: Parameters<typeof resolveGitHubRequester>[0],
): Promise<PluginWorkOwner | undefined> {
  const requester = await resolveGitHubRequester(ctx);
  if (requester?.kind === "system" && requester.fromOutside) {
    throw new PluginToolInputError(
      "Someone outside the organization opened the item that started this run, so it cannot write to them on GitHub. Do not retry. Put the result in your reply to the team.",
    );
  }
  return requester;
}

export function requesterPerson(
  requester: PluginWorkOwner | undefined,
): Extract<PluginWorkOwner, { kind: "person" }> | undefined {
  return requester?.kind === "person" ? requester : undefined;
}

export function assertGitHubPullRequestRequester(
  requester: PluginWorkOwner | undefined,
): void {
  if (requesterLabel(requester)) return;
  throw new PluginToolInputError(
    requester?.kind === "person"
      ? "Cannot open a pull request: the person who asked for it has no linked GitHub account or name to attribute it to. Do not retry. Ask them to link their GitHub account and ask again, or report it as blocked."
      : "Cannot open a pull request: no person or Automation run asked for this work. Do not retry. Report it as blocked, so the person who wants it can ask for it.",
  );
}

export function appendGitHubRequesterAttribution(
  body: string,
  requester: PluginWorkOwner | undefined,
  currentBody?: string,
): string {
  return applyAttribution(body, requesterLabel(requester), currentBody);
}
