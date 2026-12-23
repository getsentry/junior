import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { credentialLogContext } from "@/chat/credentials/context";
import type { LogContext } from "@/chat/log-context";
import { logWarn, setSentryUser, withSpan } from "@/chat/logging";
import {
  egressDecisionAttributes,
  executeCredentialedEgressRequest,
  type CredentialedEgressHttpInterceptor,
} from "@/chat/egress/credentialed";
import {
  classifySandboxCredentialRequest,
  sandboxRequestGetsCredential,
  type SandboxCredentialRequest,
} from "@/chat/sandbox/egress/credential-request";
import { resolveSandboxEgressProviderForHost } from "@/chat/sandbox/egress/policy";
import { redactSandboxEgressProxyPath } from "@/chat/sandbox/egress/proxy-path";
import {
  parseSandboxEgressCredentialToken,
  setSandboxEgressAuthRequiredSignal,
  type SandboxEgressCredentialContext,
} from "@/chat/sandbox/egress/session";
import {
  shouldPropagateSandboxEgressTrace,
  type SandboxEgressTracePropagationConfig,
} from "@/chat/sandbox/egress/tracing";
import * as Sentry from "@/chat/sentry";

export type SandboxEgressHttpInterceptor = CredentialedEgressHttpInterceptor;

export interface SandboxEgressProxyDeps {
  fetch?: typeof fetch;
  interceptHttp?: SandboxEgressHttpInterceptor | undefined;
  tracePropagation?: SandboxEgressTracePropagationConfig | undefined;
}

export interface SandboxEgressRequest {
  request: Request;
  egressId: string;
  upstreamUrl: URL;
  credentialToken?: string | undefined;
}

function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

export function sandboxEgressAttributes(input: {
  egressId?: string;
  host?: string;
  method?: string;
  path?: string;
  provider?: string;
  status?: number;
}): Record<string, unknown> {
  return {
    ...(input.egressId
      ? { "app.sandbox.egress_id": input.egressId }
      : undefined),
    ...(input.provider ? { "app.provider.name": input.provider } : undefined),
    ...(input.host ? { "server.address": input.host } : undefined),
    ...(input.method ? { "http.request.method": input.method } : undefined),
    ...(input.path ? { "url.path": input.path } : undefined),
    ...(input.status
      ? { "http.response.status_code": input.status }
      : undefined),
  };
}

export function sandboxEgressRoutingAttributes(
  request: Request,
  upstreamUrl?: URL,
): Record<string, unknown> {
  const proxyUrl = new URL(request.url);
  const attributes: Record<string, unknown> = {
    "app.sandbox.egress.proxy_path": redactSandboxEgressProxyPath(
      proxyUrl.pathname,
    ),
  };
  if (upstreamUrl) {
    attributes["app.sandbox.egress.upstream_path"] = upstreamUrl.pathname;
    const gitService = upstreamUrl.searchParams.get("service");
    if (
      upstreamUrl.hostname.toLowerCase() === "github.com" &&
      (gitService === "git-upload-pack" || gitService === "git-receive-pack")
    ) {
      attributes["app.sandbox.egress.git_service"] = gitService;
    }
  }
  return attributes;
}

function sandboxEgressLogContext(
  context: SandboxEgressCredentialContext,
): LogContext {
  return {
    ...(context.threadId ? { threadId: context.threadId } : undefined),
    ...credentialLogContext(context.credentials),
  };
}

function continueSandboxEgressTrace<T>(
  request: Request,
  upstreamHost: string,
  tracePropagation: SandboxEgressTracePropagationConfig,
  credentialContext: SandboxEgressCredentialContext,
  callback: () => Promise<T>,
): Promise<T> {
  const sentryTrace = request.headers.get("sentry-trace") ?? undefined;
  const baggage = request.headers.get("baggage") ?? undefined;
  const logContext = sandboxEgressLogContext(credentialContext);
  const run = () =>
    withSpan(
      "sandbox.egress",
      "http.server",
      logContext,
      async () => {
        setSentryUser(
          logContext.userId ? { id: logContext.userId } : undefined,
        );
        return await callback();
      },
      {
        "http.request.method": request.method,
        "url.path": redactSandboxEgressProxyPath(new URL(request.url).pathname),
      },
    );
  if (
    !shouldPropagateSandboxEgressTrace(upstreamHost, tracePropagation) ||
    (!sentryTrace && !baggage)
  ) {
    return run();
  }
  return Sentry.continueTrace({ sentryTrace, baggage }, run);
}

function credentialRequestInput(
  app: Pick<PluginsContext, "catalog">,
  provider: string,
  request: Request,
): { withoutCredential?: Exclude<SandboxCredentialRequest, "placeholder"> } {
  const manifest = app.catalog.getDefinition(provider)?.manifest;
  if (!manifest) {
    throw new Error(`Plugin "${provider}" has no manifest for sandbox egress`);
  }
  const credentialRequest = classifySandboxCredentialRequest(
    manifest,
    request.headers,
  );
  if (
    credentialRequest === "placeholder" ||
    sandboxRequestGetsCredential(manifest, credentialRequest)
  ) {
    return {};
  }
  return { withoutCredential: credentialRequest };
}

export async function executeSandboxEgressRequest(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
  input: SandboxEgressRequest,
  deps: SandboxEgressProxyDeps = {},
): Promise<Response> {
  const { request, upstreamUrl } = input;
  const activeEgressId = input.egressId;
  const provider = resolveSandboxEgressProviderForHost(
    app,
    upstreamUrl.hostname,
  );
  if (!provider) {
    logWarn("sandbox.egress.provider.unresolved", {
      ...sandboxEgressAttributes({
        egressId: activeEgressId,
        host: upstreamUrl.hostname,
        method: request.method,
        path: upstreamUrl.pathname,
        status: 403,
      }),
      ...sandboxEgressRoutingAttributes(request, upstreamUrl),
      ...egressDecisionAttributes("denied", "no provider owns forwarded host"),
    });
    return jsonError("No provider owns forwarded host", 403);
  }

  const credentialContext = parseSandboxEgressCredentialToken(
    app,
    input.credentialToken,
  );
  if (!credentialContext || credentialContext.egressId !== activeEgressId) {
    logWarn("sandbox.egress.credential_context.unauthorized", {
      ...sandboxEgressAttributes({
        egressId: activeEgressId,
        host: upstreamUrl.hostname,
        method: request.method,
        path: upstreamUrl.pathname,
        provider,
        status: 403,
      }),
      ...sandboxEgressRoutingAttributes(request, upstreamUrl),
      ...egressDecisionAttributes(
        "denied",
        "credential context is not authorized",
      ),
    });
    return jsonError(
      "Sandbox egress credential context is not authorized",
      403,
    );
  }

  return await continueSandboxEgressTrace(
    request,
    upstreamUrl.hostname,
    deps.tracePropagation ?? {},
    credentialContext,
    async () => {
      const result = await executeCredentialedEgressRequest(app, {
        activeEgressId,
        credentialContext,
        deps,
        provider,
        request,
        upstreamUrl,
        ...credentialRequestInput(app, provider, request),
      });
      if (result.authRequired) {
        await setSandboxEgressAuthRequiredSignal(
          app,
          credentialContext,
          result.authRequired,
        );
      }
      return result.response;
    },
  );
}
