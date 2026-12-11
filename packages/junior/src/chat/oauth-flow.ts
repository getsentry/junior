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
import { buildSlackOAuthAuthorizationMessage } from "@/chat/slack/oauth-authorization-message";
import type { KnownBlock } from "@slack/types";
import * as z from "zod";
import { createPkcePair, setPkceChallenge } from "@/chat/plugins/auth/pkce";

type PrivateDeliveryResult = "in_context" | "fallback_dm" | false;

export type OAuthStatePayload = {
  userId: string;
  provider: string;
  actor: Actor;
  channelId?: string | undefined;
  destination?: Destination;
  source?: Source;
  threadTs?: string | undefined;
  resumeConversationId?: string | undefined;
  resumeSessionId?: string | undefined;
  scope?: string | undefined;
  codeVerifier?: string | undefined;
  coreTurn?: CoreTurnLink | undefined;
};

/**
 * The core Turn that waits on this sign-in. Only the core sign-in gate sets
 * it. Main's resume ids stay unset, so main's callback paths do not read a
 * core Turn as one of its paused Turns.
 */
export type CoreTurnLink = { conversationId: string; turnId: string };

type OAuthFlowInput = {
  actorId: string;
  /** The person who connects. The callback links the account to them. */
  actor: Actor;
  channelId?: string | undefined;
  destination?: Destination | undefined;
  source?: Source | undefined;
  threadTs?: string | undefined;
  activeSkillName?: string;
  resumeConversationId?: string | undefined;
  resumeSessionId?: string | undefined;
  scope?: string;
  authorization?: OAuthAuthorization | undefined;
  coreTurn?: CoreTurnLink | undefined;
};

/** How long a plugin authorization link works. */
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
  resumeConversationId: optionalStateStringSchema,
  resumeSessionId: optionalStateStringSchema,
  scope: optionalStateStringSchema,
  /** PKCE verifier, for providers with `oauth.pkce`. */
  codeVerifier: optionalStateStringSchema,
  coreTurn: z
    .object({ conversationId: z.string().min(1), turnId: z.string().min(1) })
    .optional()
    .catch(undefined),
});

/** Parse OAuth callback state that was persisted before a provider redirect. */
export function parseOAuthStatePayload(
  value: unknown,
): OAuthStatePayload | undefined {
  const parsed = oauthStatePayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Return the manifest-owned display label for a provider. */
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

/**
 * Authorization links must only be visible to the requesting user.
 * Try in-context private delivery first, then fall back to a DM.
 */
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

/** Present one OAuth request through the active surface's private delivery. */
export async function deliverOAuthAuthorization(
  app: Pick<AppContext, "config">,
  request: OAuthAuthorizationRequest,
  input: {
    authorization?: OAuthAuthorization | undefined;
    channelId?: string | undefined;
    threadTs?: string | undefined;
    userId: string;
  },
): Promise<PrivateDeliveryResult> {
  if (input.authorization) {
    await input.authorization.deliver(request);
    return "in_context";
  }
  return await deliverPrivateMessage(app, {
    channelId: input.channelId,
    threadTs: input.threadTs,
    userId: input.userId,
    ...buildSlackOAuthAuthorizationMessage(request),
  });
}

/** Initiate an OAuth authorization code flow for a provider and deliver the auth link to the user. */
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
  const pkce = providerConfig.pkce ? createPkcePair() : undefined;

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
      ...(input.resumeConversationId
        ? { resumeConversationId: input.resumeConversationId }
        : undefined),
      ...(input.resumeSessionId
        ? { resumeSessionId: input.resumeSessionId }
        : undefined),
      ...(requestedScope ? { scope: requestedScope } : undefined),
      ...(pkce ? { codeVerifier: pkce.verifier } : undefined),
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
  if (pkce) setPkceChallenge(authorizeParams, pkce.challenge);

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
      threadTs: input.threadTs,
      userId: input.actorId,
    }),
  };
}
