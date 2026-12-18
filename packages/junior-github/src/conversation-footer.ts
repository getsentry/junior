import { PluginToolInputError } from "@sentry/junior-plugin-api";

export const GITHUB_SESSION_FOOTER_START =
  "<!-- junior-session-footer:start -->";
export const GITHUB_SESSION_FOOTER_END = "<!-- junior-session-footer:end -->";
const GITHUB_CONVERSATION_ID_MARKER = "junior-conversation-id:";

function nonEmptyString(value: string | undefined, name: string): string {
  if (!value?.trim()) {
    throw new PluginToolInputError(
      `${name} is missing in this Turn, so the GitHub footer cannot be added. No change to the call can fix this.`,
    );
  }
  return value.trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function sentryConversationUrl(threadId: string): string | undefined {
  const dsn = process.env["SENTRY_DSN"]?.trim();
  const orgSlug = process.env["SENTRY_ORG_SLUG"]?.trim();
  if (!dsn || !orgSlug) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(dsn);
  } catch {
    return undefined;
  }

  const projectId = parsed.pathname.split("/").filter(Boolean).at(-1);
  if (!parsed.hostname || !projectId) {
    return undefined;
  }

  const encodedThreadId = encodeURIComponent(threadId);
  const params = new URLSearchParams({ project: projectId });
  const path = `explore/conversations/${encodedThreadId}/?${params.toString()}`;

  if (
    parsed.hostname === "sentry.io" ||
    parsed.hostname.endsWith(".sentry.io")
  ) {
    return `https://${orgSlug}.sentry.io/${path}`;
  }

  const port = parsed.port ? `:${parsed.port}` : "";
  return `${parsed.protocol}//${parsed.hostname}${port}/organizations/${orgSlug}/${path}`;
}

export function githubConversationFooter(
  threadId: string,
  dashboardUrl?: string,
  earlierThreadIds: string[] = [],
): string | undefined {
  const id = nonEmptyString(threadId, "threadId");
  const normalizedDashboardUrl = dashboardUrl?.trim();
  const sentryUrl = sentryConversationUrl(id);
  const sessionLinks = normalizedDashboardUrl
    ? `[View Session](${normalizedDashboardUrl})${sentryUrl ? ` [[Sentry]](${sentryUrl})` : ""}`
    : sentryUrl
      ? `[View Session in Sentry](${sentryUrl})`
      : undefined;
  if (!sessionLinks) {
    return undefined;
  }
  const markers = [...new Set([id, ...earlierThreadIds])]
    .map(
      (markerId) =>
        `<!-- ${GITHUB_CONVERSATION_ID_MARKER}${encodeURIComponent(markerId)} -->`,
    )
    .join("\n");
  return `${GITHUB_SESSION_FOOTER_START}\n${markers}\n\n--\n\n${sessionLinks}\n\n${GITHUB_SESSION_FOOTER_END}`;
}

export function githubThreadIds(body: string | null | undefined): string[] {
  if (!body) return [];
  const ids = new Set<string>();
  const footer = new RegExp(
    `${escapeRegExp(GITHUB_SESSION_FOOTER_START)}[\\s\\S]*?${escapeRegExp(GITHUB_SESSION_FOOTER_END)}`,
    "g",
  );
  const marker = new RegExp(
    `<!--\\s*${escapeRegExp(GITHUB_CONVERSATION_ID_MARKER)}([^\\s]+)\\s*-->`,
    "g",
  );
  for (const footerMatch of body.matchAll(footer)) {
    for (const markerMatch of footerMatch[0].matchAll(marker)) {
      try {
        const id = decodeURIComponent(markerMatch[1] ?? "").trim();
        if (id) ids.add(id);
      } catch {
        continue;
      }
    }
  }
  return [...ids];
}

export function appendGitHubFooter(
  body: string,
  threadId: string,
  dashboardUrl?: string,
  currentBody?: string,
): string {
  const normalizedBody = body.trimEnd();
  const footer = githubConversationFooter(
    threadId,
    dashboardUrl,
    githubThreadIds(currentBody),
  );
  const existingFooter = new RegExp(
    `${escapeRegExp(GITHUB_SESSION_FOOTER_START)}[\\s\\S]*?${escapeRegExp(GITHUB_SESSION_FOOTER_END)}`,
  );
  if (existingFooter.test(normalizedBody)) {
    return footer
      ? normalizedBody.replace(existingFooter, footer)
      : normalizedBody.replace(existingFooter, "").trimEnd();
  }
  if (!footer) {
    return normalizedBody;
  }
  return normalizedBody ? `${normalizedBody}\n\n${footer}` : footer;
}
