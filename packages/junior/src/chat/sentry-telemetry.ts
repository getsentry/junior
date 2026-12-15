import {
  createSentryClient,
  type SdkResult,
  type SentryClient,
} from "@sentry/api";

export type SentryTelemetrySetting =
  | "SENTRY_DSN"
  | "SENTRY_ORG_SLUG"
  | "SENTRY_READ_TOKEN";

export interface SentryTelemetry {
  client: SentryClient;
  org: string;
  projectId: string;
}

export type SentryTelemetryResponse<T> =
  | { status: "ok"; data: T }
  | { status: "rate_limited" }
  | { status: "denied" };

const env = (name: SentryTelemetrySetting) =>
  process.env[name]?.trim() || undefined;

function apiUrlOf(dsn: URL): string {
  const region = /^o\d+\.ingest\.((?:[a-z]+\.)?sentry\.io)$/.exec(dsn.host);
  if (region) return `https://${region[1]}`;
  const prefix = dsn.pathname.split("/").slice(0, -1).join("/");
  return `${dsn.protocol}//${dsn.host}${prefix}`;
}

export function sentryTelemetry():
  | SentryTelemetry
  | { missing: SentryTelemetrySetting[] } {
  const dsn = env("SENTRY_DSN");
  const org = env("SENTRY_ORG_SLUG");
  const token = env("SENTRY_READ_TOKEN");
  const url = dsn && URL.canParse(dsn) ? new URL(dsn) : undefined;
  const projectId = url?.pathname.split("/").at(-1);
  if (!url || !projectId || !org || !token) {
    return {
      missing: [
        ...(projectId ? [] : ["SENTRY_DSN" as const]),
        ...(org ? [] : ["SENTRY_ORG_SLUG" as const]),
        ...(token ? [] : ["SENTRY_READ_TOKEN" as const]),
      ],
    };
  }
  return {
    client: createSentryClient({ baseUrl: apiUrlOf(url), auth: token }),
    org,
    projectId,
  };
}

export function telemetryResponse<T>(
  result: SdkResult<T>,
  what: string,
): SentryTelemetryResponse<T> {
  if (!("error" in result)) return { status: "ok", data: result.data };
  const status = result.response?.status;
  if (status === 429) return { status: "rate_limited" };
  if (status === 401 || status === 403) return { status: "denied" };
  throw new Error(`Sentry ${what} read failed with status ${status}.`, {
    cause: result.error,
  });
}
