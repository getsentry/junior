import * as Sentry from "@/chat/sentry";
import type { BaseContext } from "@/base-context";

function getSentryOrgSlug(
  app: Pick<BaseContext, "config">,
): string | undefined {
  return app.config.deployment.sentryOrgSlug;
}

function isSentrySaasDsnHost(host: string): boolean {
  return host === "sentry.io" || host.endsWith(".sentry.io");
}

function buildSentryWebBaseUrl(dsn: {
  host: string;
  path?: string;
  port?: string;
  protocol: string;
}): string {
  if (isSentrySaasDsnHost(dsn.host)) {
    return "https://sentry.io";
  }

  const port = dsn.port ? `:${dsn.port}` : "";
  const path = dsn.path ? `/${dsn.path}` : "";
  return `${dsn.protocol}://${dsn.host}${port}${path}`;
}

function buildSentryOrgPath(
  app: Pick<BaseContext, "config">,
  args: {
    path: string;
    query?: Record<string, string>;
  },
): string | undefined {
  const client = Sentry.getClient();
  const dsn = client?.getDsn();
  if (!dsn?.host || !dsn.projectId) {
    return undefined;
  }

  const orgSlug = getSentryOrgSlug(app);
  if (!orgSlug) {
    return undefined;
  }

  const params = new URLSearchParams();
  params.set("project", dsn.projectId);
  if (args.query) {
    for (const [key, value] of Object.entries(args.query)) {
      params.set(key, value);
    }
  }
  const path = `${args.path}?${params.toString()}`;

  if (isSentrySaasDsnHost(dsn.host)) {
    return `https://${orgSlug}.sentry.io/${path}`;
  }

  return `${buildSentryWebBaseUrl(dsn)}/organizations/${orgSlug}/${path}`;
}

export function buildSentryThreadUrl(
  app: Pick<BaseContext, "config">,
  threadId: string,
): string | undefined {
  return buildSentryOrgPath(app, {
    path: `explore/conversations/${encodeURIComponent(threadId)}/`,
  });
}

export function buildSentryEventUrl(
  app: Pick<BaseContext, "config">,
  eventId: string,
): string | undefined {
  return buildSentryOrgPath(app, {
    path: "issues/",
    query: { query: eventId },
  });
}

export function formatSentryEventReference(
  app: Pick<BaseContext, "config">,
  eventId: string,
): string {
  const reference = `event_id=${eventId}`;
  const url = buildSentryEventUrl(app, eventId);
  return url ? `[${reference}](${url})` : `\`${reference}\``;
}
