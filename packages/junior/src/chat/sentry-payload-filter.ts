import { getCurrentThreadPrivacy } from "@/chat/thread-privacy";
import { isPushServiceHost } from "@/chat/notifications/push-endpoint";
import { redactOAuthGatewayPath } from "@/chat/oauth-gateway-path";
import { redactSandboxEgressProxyPath } from "@/chat/sandbox/egress/proxy-path";
import { redactPayloadSecrets } from "@/chat/secret-redaction";
import { promoteHttpRouteName } from "@/chat/sentry-route-name";
import { consumePrivateTraceResultMarker } from "@/chat/tool-support/private-trace-result";
import type * as Sentry from "@/chat/sentry";

type AttributeMap = Record<string, unknown>;
type AttributeContainer = {
  attributes?: AttributeMap;
  data?: AttributeMap;
};
type RequestContainer = {
  data?: unknown;
  headers?: Record<string, unknown>;
  query_string?: unknown;
  url?: string;
};
type SentrySpan = Parameters<
  NonNullable<Sentry.NodeOptions["beforeSendSpan"]>
>[0];
type SentryLog = Parameters<
  NonNullable<Sentry.NodeOptions["beforeSendLog"]>
>[0];

const PAYLOAD_ATTRIBUTE_KEYS = new Set([
  "app.message.input",
  "app.message.output",
  "gen_ai.embeddings.input",
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "gen_ai.tool.definitions",
]);
const URL_ATTRIBUTE_KEYS = new Set([
  "http.target",
  "http.url",
  "url",
  "url.full",
  "url.path",
]);
const SLACK_FILE_HOST = "files.slack.com";
const SECRET_HEADER_NAMES = new Set([
  "authorization",
  "forwarded",
  "referer",
  "vercel-forwarded-path",
  "x-hub-signature",
  "x-hub-signature-256",
  "x-junior-local-credential-signature",
  "x-junior-sandbox-egress-token",
  "x-slack-signature",
]);
const SDK_REQUEST_HEADER_PREFIX = "http.request.header.";

const SPAN_METHOD = /^[A-Z]+$/;

function scrubUrl(value: string): string {
  const url = value.split(/[?#]/, 1)[0] ?? value;
  const host = url.includes("://") ? urlHost(url) : undefined;
  if (host && isPushServiceHost(host)) {
    return `https://${host}`;
  }
  return redactOAuthGatewayPath(redactSandboxEgressProxyPath(url));
}

function scrubSpanName(name: string): string {
  const space = name.indexOf(" ");
  if (space < 1) return name;
  const method = name.slice(0, space);
  const target = name.slice(space + 1);
  const isUrl = ["https://", "http://", "/"].some((prefix) =>
    target.startsWith(prefix),
  );
  if (!SPAN_METHOD.test(method) || !isUrl || /\s/.test(target)) return name;
  return `${method} ${scrubUrl(target)}`;
}

function isSecretHeaderAttribute(key: string): boolean {
  const lowerKey = key.toLowerCase();
  if (
    lowerKey.startsWith(SDK_REQUEST_HEADER_PREFIX) &&
    SECRET_HEADER_NAMES.has(
      lowerKey.slice(SDK_REQUEST_HEADER_PREFIX.length).replaceAll("_", "-"),
    )
  ) {
    return true;
  }
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    normalized.endsWith("xjuniorlocalcredentialsignature") ||
    normalized.endsWith("xjuniorsandboxegresstoken")
  );
}

function urlHost(value: string): string | undefined {
  try {
    return new URL(value).hostname;
  } catch {
    return undefined;
  }
}

function isHostOnly(host: string): boolean {
  return host === SLACK_FILE_HOST || isPushServiceHost(host);
}

function hostOnlyRequestHost(attributes: AttributeMap): string | undefined {
  const address = attributes["server.address"];
  if (typeof address === "string" && isHostOnly(address)) {
    return address;
  }
  for (const key of URL_ATTRIBUTE_KEYS) {
    const value = attributes[key];
    const host = typeof value === "string" ? urlHost(value) : undefined;
    if (host && isHostOnly(host)) {
      return host;
    }
  }
  return undefined;
}

function keepOnlyHost(attributes: AttributeMap, host: string): void {
  for (const key of URL_ATTRIBUTE_KEYS) {
    const value = attributes[key];
    if (typeof value !== "string") {
      continue;
    }
    if (value.includes("://")) {
      attributes[key] = `https://${host}`;
    } else {
      delete attributes[key];
    }
  }
}

function scrubSensitiveUrlAttributes(
  attributes: AttributeMap | undefined,
): void {
  if (!attributes) {
    return;
  }
  delete attributes["url.query"];
  delete attributes["url.fragment"];
  delete attributes["http.request.body.data"];

  for (const key of Object.keys(attributes)) {
    if (isSecretHeaderAttribute(key)) {
      delete attributes[key];
    }
  }
  const hostOnly = hostOnlyRequestHost(attributes);
  if (hostOnly) {
    keepOnlyHost(attributes, hostOnly);
    return;
  }
  for (const key of URL_ATTRIBUTE_KEYS) {
    const value = attributes[key];
    if (typeof value === "string") {
      attributes[key] = scrubUrl(value);
    }
  }
}

function scrubSensitiveRequest(request: RequestContainer | undefined): void {
  if (!request) {
    return;
  }
  const url = request.url;
  if (url !== undefined) {
    request.url = scrubUrl(url);
  }
  delete request.query_string;
  delete request.data;
  if (!request.headers) {
    return;
  }
  for (const key of Object.keys(request.headers)) {
    if (SECRET_HEADER_NAMES.has(key.toLowerCase())) {
      delete request.headers[key];
    }
  }
}

function hasPayloadAttributes(attributes: AttributeMap): boolean {
  return Object.keys(attributes).some((key) => PAYLOAD_ATTRIBUTE_KEYS.has(key));
}

function redactPublicPayloadAttributes(attributes: AttributeMap): void {
  for (const key of PAYLOAD_ATTRIBUTE_KEYS) {
    const value = attributes[key];
    if (typeof value === "string") {
      attributes[key] = redactPayloadSecrets(value);
    }
  }
}

function scrubPayloadAttributes(attributes: AttributeMap | undefined): void {
  if (!attributes || !hasPayloadAttributes(attributes)) {
    return;
  }

  if (getCurrentThreadPrivacy() === "public") {
    redactPublicPayloadAttributes(attributes);
    return;
  }

  const preserveProjectedToolResult =
    consumePrivateTraceResultMarker(attributes);
  let redacted = false;
  for (const key of PAYLOAD_ATTRIBUTE_KEYS) {
    if (key === "gen_ai.tool.call.result" && preserveProjectedToolResult) {
      continue;
    }
    if (key in attributes) {
      redacted = true;
    }
    delete attributes[key];
  }
  if (redacted) {
    attributes["app.conversation.payload_redacted"] = true;
  }
}

function scrubContainer(container: AttributeContainer | undefined): void {
  if (!container) {
    return;
  }
  scrubPayloadAttributes(container.data);
  scrubPayloadAttributes(container.attributes);
  scrubSensitiveUrlAttributes(container.data);
  scrubSensitiveUrlAttributes(container.attributes);
}

export function scrubPrivateSentryEvent<T extends Sentry.Event>(event: T): T {
  const eventRecord = event as AttributeContainer;
  scrubContainer(eventRecord);
  scrubSensitiveRequest(event.request);
  if (event.transaction) {
    event.transaction = scrubSpanName(event.transaction);
  }
  scrubContainer(event.contexts?.trace);

  for (const breadcrumb of event.breadcrumbs ?? []) {
    scrubContainer(breadcrumb);
  }

  return event;
}

export function scrubPrivateSentrySpan(span: SentrySpan): SentrySpan {
  scrubContainer(span);
  span.name = scrubSpanName(span.name);
  const segmentName = span.attributes?.["sentry.segment.name"];
  if (span.attributes && typeof segmentName === "string") {
    span.attributes["sentry.segment.name"] = scrubSpanName(segmentName);
  }
  promoteHttpRouteName(span);
  return span;
}

export function scrubPrivateSentryLog(log: SentryLog): SentryLog | null {
  scrubContainer(log);
  return log;
}
