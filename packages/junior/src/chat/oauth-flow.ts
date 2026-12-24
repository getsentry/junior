import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import { randomBytes } from "node:crypto";
import {
  actorSchema,
  destinationSchema,
  sourceSchema,
  type Actor,
  type Destination,
  type Source,
} from "@sentry/junior-plugin-api";
import { logInfo } from "@/chat/logging";
import { pluginEnvValue } from "@/chat/plugins/plugin-env";
import type {
  OAuthAuthorization,
  OAuthAuthorizationRequest,
  PrivateDeliveryResult,
} from "@/chat/oauth-authorization";
import { createOAuthGatewayLink } from "@/chat/oauth-gateway";
import * as z from "zod";

type OAuthStatePayload = {
  userId: string;
  provider: string;
  actor: Actor;
  channelId?: string | undefined;
  destination?: Destination;
  source?: Source;
  threadTs?: string | undefined;
  resumeThreadId?: string | undefined;
  resumeSessionId?: string | undefined;
  scope?: string | undefined;
  coreTurn?: CoreTurnLink | undefined;
};

export type CoreTurnLink = { threadId: string; turnId: string };

type OAuthFlowInput = {
  actorId: string;
  actor: Actor;
  channelId?: string | undefined;
  destination?: Destination | undefined;
  source?: Source | undefined;
  threadTs?: string | undefined;
  activeSkillName?: string;
  resumeThreadId?: string | undefined;
  resumeSessionId?: string | undefined;
  scope?: string;
  authorization: OAuthAuthorization;
  coreTurn?: CoreTurnLink | undefined;
};

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

const optionalStateStringSchema = z.string().min(1).optional().catch(undefined);

const oauthStatePayloadSchema = z.object({
  userId: z.string(),
  provider: z.string(),
  actor: actorSchema,
  channelId: optionalStateStringSchema,
  destination: destinationSchema.optional(),
  source: sourceSchema.optional(),
  threadTs: optionalStateStringSchema,
  resumeThreadId: optionalStateStringSchema,
  resumeSessionId: optionalStateStringSchema,
  scope: optionalStateStringSchema,
  coreTurn: z
    .object({ threadId: z.string().min(1), turnId: z.string().min(1) })
    .optional()
    .catch(undefined),
});

export function parseOAuthStatePayload(
  value: unknown,
): OAuthStatePayload | undefined {
  const parsed = oauthStatePayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function formatProviderLabel(
  app: Pick<PluginsContext, "catalog">,
  provider: string,
): string {
  const displayName = app.catalog.getDisplayName(provider);
  if (!displayName) {
    throw new Error(`Unknown plugin provider display name: "${provider}"`);
  }
  return displayName;
}

export async function deliverOAuthAuthorization(
  app: Pick<BaseContext, "config" | "state">,
  providerRequest: OAuthAuthorizationRequest,
  input: {
    authorization: OAuthAuthorization;
    kind: "mcp" | "plugin";
    provider: string;
    state: string;
    userId: string;
  },
): Promise<PrivateDeliveryResult> {
  const request =
    input.authorization.callback === "loopback"
      ? providerRequest
      : {
          ...providerRequest,
          authorizationUrl: await createOAuthGatewayLink(app, {
            authorizationUrl: providerRequest.authorizationUrl,
            credentialUserId: input.userId,
            expiresInMs: providerRequest.expiresInMs,
            provider: input.provider,
            state: input.state,
          }),
        };
  return await input.authorization.deliver(request, {
    kind: input.kind,
    provider: input.provider,
  });
}

export async function startOAuthFlow(
  app: Pick<BaseContext, "config" | "state"> & Pick<PluginsContext, "catalog">,
  provider: string,
  input: OAuthFlowInput,
): Promise<
  { ok: false; error: string } | { ok: true; delivery: PrivateDeliveryResult }
> {
  const providerConfig = app.catalog.getOAuthConfig(provider);
  if (!providerConfig) {
    return {
      ok: false,
      error: `Provider "${provider}" does not support OAuth authorization`,
    };
  }

  const clientId = pluginEnvValue(app, providerConfig.clientIdEnv);
  if (!clientId) {
    return {
      ok: false,
      error: `Missing ${providerConfig.clientIdEnv} environment variable`,
    };
  }

  const baseUrl = app.config.deployment.baseUrl;
  if (!baseUrl) {
    return {
      ok: false,
      error:
        "Cannot determine base URL (set JUNIOR_BASE_URL or deploy to Vercel)",
    };
  }

  const state = input.authorization.createState
    ? await input.authorization.createState()
    : randomBytes(32).toString("hex");
  const requestedScope = input.scope ?? providerConfig.scope;

  await app.state.set(
    `oauth-state:${state}`,
    {
      userId: input.actorId,
      provider,
      actor: input.actor,
      ...(input.channelId ? { channelId: input.channelId } : undefined),
      ...(input.destination ? { destination: input.destination } : undefined),
      ...(input.source ? { source: input.source } : undefined),
      ...(input.threadTs ? { threadTs: input.threadTs } : undefined),
      ...(input.resumeThreadId
        ? { resumeThreadId: input.resumeThreadId }
        : undefined),
      ...(input.resumeSessionId
        ? { resumeSessionId: input.resumeSessionId }
        : undefined),
      ...(requestedScope ? { scope: requestedScope } : undefined),
      ...(input.coreTurn ? { coreTurn: input.coreTurn } : undefined),
    } satisfies OAuthStatePayload,
    OAUTH_STATE_TTL_MS,
  );

  const authorizeParams = new URLSearchParams({
    client_id: clientId,
    state,
    redirect_uri: `${baseUrl}${providerConfig.callbackPath}`,
    response_type: "code",
  });
  if (requestedScope) {
    authorizeParams.set("scope", requestedScope);
  }
  for (const [key, value] of Object.entries(
    providerConfig.authorizeParams ?? {},
  )) {
    authorizeParams.set(key, value);
  }

  logInfo("jr_rpc.oauth.started", {
    "app.credential.provider": provider,
    ...(input.activeSkillName
      ? { "app.skill.name": input.activeSkillName }
      : undefined),
  });

  const authorizationUrl = `${providerConfig.authorizeEndpoint}?${authorizeParams.toString()}`;
  const authorizationRequest = {
    authorizationUrl,
    label: `Connect your ${formatProviderLabel(app, provider)} account`,
    completionText:
      input.resumeSessionId || input.coreTurn
        ? "Once you've authorized, I'll continue automatically."
        : "Once you've authorized, you'll see a confirmation in Slack.",
    expiresInMs: OAUTH_STATE_TTL_MS,
  };
  return {
    ok: true,
    delivery: await deliverOAuthAuthorization(app, authorizationRequest, {
      authorization: input.authorization,
      kind: "plugin",
      provider,
      state,
      userId: input.actorId,
    }),
  };
}
