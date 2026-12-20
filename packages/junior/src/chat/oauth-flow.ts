import type { AppContext } from "@/app/context-types";
import { randomBytes } from "node:crypto";
import {
  actorSchema,
  destinationSchema,
  sourceSchema,
  type Actor,
  type Destination,
  type Source,
} from "@sentry/junior-plugin-api";
import { logInfo, logWarn } from "@/chat/logging";
import { pluginEnvValue } from "@/chat/plugins/plugin-env";
import {
  getSlackClient,
  isDmChannel,
  withSlackRetries,
} from "@/chat/slack/client";
import {
  postSlackEphemeralMessage,
  // ast-grep-ignore: no-raw-slack-turn-post -- private auth link, ephemeral or DM, not Turn output
  postSlackMessage,
} from "@/chat/slack/outbound";
import type {
  OAuthAuthorization,
  OAuthAuthorizationRequest,
} from "@/chat/oauth-authorization";
import { createOAuthGatewayLink } from "@/chat/oauth-gateway";
import { buildSlackOAuthAuthorizationMessage } from "@/chat/slack/oauth-authorization-message";
import type { KnownBlock } from "@slack/types";
import * as z from "zod";

type PrivateDeliveryResult = "in_context" | "fallback_dm" | false;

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
  authorization?: OAuthAuthorization | undefined;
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
  app: Pick<AppContext, "catalog">,
  provider: string,
): string {
  const displayName = app.catalog.getDisplayName(provider);
  if (!displayName) {
    throw new Error(`Unknown plugin provider display name: "${provider}"`);
  }
  return displayName;
}

export async function deliverPrivateMessage(
  app: Pick<AppContext, "config">,
  input: {
    channelId?: string | undefined;
    threadTs?: string | undefined;
    userId: string;
    text: string;
    blocks?: KnownBlock[];
  },
): Promise<PrivateDeliveryResult> {
  let client: ReturnType<typeof getSlackClient>;
  try {
    client = getSlackClient(app);
  } catch {
    logWarn("oauth.private_delivery.skipped", {
      "app.reason": "missing_bot_token",
    });
    return false;
  }

  if (input.channelId) {
    try {
      if (isDmChannel(input.channelId)) {
        // ast-grep-ignore: no-raw-slack-turn-post -- private auth link, ephemeral or DM, not Turn output
        await postSlackMessage(app, {
          channelId: input.channelId,
          text: input.text,
          blocks: input.blocks,
          threadTs: input.threadTs,
        });
      } else {
        await postSlackEphemeralMessage(app, {
          channelId: input.channelId,
          userId: input.userId,
          text: input.text,
          blocks: input.blocks,
          threadTs: input.threadTs,
        });
      }
      return "in_context";
    } catch (error) {
      logWarn("oauth.private_delivery.failed", {
        "app.slack.error":
          error instanceof Error ? error.message : String(error),
        "app.slack.channel": input.channelId,
      });
    }
  }

  try {
    const dmChannelId = (
      await withSlackRetries(
        () => client.conversations.open({ users: input.userId }),
        3,
        {
          action: "conversations.open",
          spanAttributes: { "app.slack.user_id": input.userId },
        },
      )
    ).channel?.id;
    if (!dmChannelId) {
      logWarn("oauth.dm.fallback.failed", { "app.reason": "no_dm_channel_id" });
      return false;
    }

    // ast-grep-ignore: no-raw-slack-turn-post -- private auth link, ephemeral or DM, not Turn output
    await postSlackMessage(app, {
      channelId: dmChannelId,
      text: input.text,
      blocks: input.blocks,
    });
    return "fallback_dm";
  } catch (error) {
    logWarn("oauth.dm.fallback.failed", {
      "app.slack.error": error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export async function deliverOAuthAuthorization(
  app: Pick<AppContext, "config" | "state">,
  providerRequest: OAuthAuthorizationRequest,
  input: {
    authorization?: OAuthAuthorization | undefined;
    channelId?: string | undefined;
    kind: "mcp" | "plugin";
    provider: string;
    state: string;
    threadTs?: string | undefined;
    userId: string;
  },
): Promise<PrivateDeliveryResult> {
  const request =
    input.authorization?.callback === "loopback"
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
  if (input.authorization) {
    await input.authorization.deliver(request, {
      kind: input.kind,
      provider: input.provider,
    });
    return "in_context";
  }
  return await deliverPrivateMessage(app, {
    channelId: input.channelId,
    threadTs: input.threadTs,
    userId: input.userId,
    ...buildSlackOAuthAuthorizationMessage(request),
  });
}

export async function startOAuthFlow(
  app: Pick<AppContext, "catalog" | "config" | "state">,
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

  const state = input.authorization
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
      channelId: input.channelId,
      kind: "plugin",
      provider,
      state,
      threadTs: input.threadTs,
      userId: input.actorId,
    }),
  };
}
