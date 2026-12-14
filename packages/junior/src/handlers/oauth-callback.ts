/**
 * OAuth callbacks exchange and store credentials. Public signed callbacks
 * relay to the owning CLI, which controls local continuation. Slack callbacks
 * save readiness and wake the conversation worker. They do not run the agent
 * or change its history.
 */
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { authorizationId } from "@/chat/oauth-authorization";
import { hasRequiredOAuthScope } from "@/chat/credentials/oauth-scope";
import { coerceThreadState } from "@/chat/state/thread";

import {
  formatProviderLabel,
  parseOAuthStatePayload,
  type OAuthStatePayload,
} from "@/chat/oauth-flow";

// ast-grep-ignore: no-raw-slack-turn-post -- "Account connected" notice when no Turn resumes
import { postSlackMessage } from "@/chat/slack/outbound";

import { logAudit, logWarn, runBestEffort } from "@/chat/logging";
import { htmlCallbackResponse } from "@/handlers/oauth-html";
import { getPersistedThreadState } from "@/chat/runtime/thread-state";

import type { AppContext } from "@/app/context-types";
import {
  buildOAuthTokenRequest,
  parseOAuthTokenResponse,
} from "@/chat/plugins/auth/oauth-request";
import { resolvePluginOAuthAccount } from "@/chat/plugins/credential-hooks";
import { pluginEnvValue } from "@/chat/plugins/plugin-env";

import { publishAppHomeView } from "@/chat/slack/app-home";
import { getSlackClient } from "@/chat/slack/client";

import { getTurnRecord } from "@/chat/task-execution/checkpoint";
import {
  recordAuthenticationLinked,
  recordAuthorizationCompleted,
} from "@/threads/projection";
import { getThreadPendingAuth } from "@/chat/services/pending-auth";
import { escapeHtml } from "@/api/html";
import {
  getDashboardSettingsLink,
  getDashboardThreadLink,
} from "@/chat/dashboard-link";
import type { WaitUntilFn } from "@/handlers/types";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  wakeAuthorizedTurn,
  wakePausedTurn,
} from "@/chat/task-execution/turn-wake";

import { relayLocalOAuthCallback } from "@/chat/local/oauth-relay";
import {
  findUserByVerifiedEmails,
  upsertLinkedIdentity,
} from "@/chat/identities/sql";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { readIdentityById } from "@/chat/plugins/viewer";
import { isNativeIdentityProvider } from "@/chat/identities/identity";
import type { SlackActor, WebActor } from "@/chat/actor";
import type { PluginProviderAccount } from "@sentry/junior-plugin-api";
import { lookupSlackUserProfile } from "@/chat/slack/users";
import { parseSlackUserId } from "@/chat/slack/ids";
import { deleteWebAuthorization } from "@/threads/web-authorization";
import { resumeSignInTurn } from "@/turn-steps/auth-callback";
import type { HostEngineContext } from "@/turn-steps/engine-context";

interface OAuthCallbackOptions {
  /** The bot name, which brands the callback page. */
  botName: string;
  /** Plugin catalog that owns the provider's OAuth config. */
  catalog: AppContext["catalog"];
  /** Queue used to wake parked turns after authorization completes. */
  conversationWorkQueue?: ThreadWorkQueue;
  /** Continues the core Turn that waits on the sign-in, if any. */
  engineCtx?: HostEngineContext;
}

function htmlErrorResponse(
  botName: string,
  title: string,
  message: string,
  status: number,
): Response {
  return htmlCallbackResponse(escapeHtml(title), escapeHtml(message), status, {
    botName,
  });
}

function oauthTokenErrorAttributes(
  provider: string,
  endpoint: string,
  status?: number,
): Record<string, string | number> {
  return {
    "app.credential.provider": provider,
    "app.oauth.error.phase": "token_exchange",
    "server.address": new URL(endpoint).hostname,
    ...(status !== undefined
      ? { "http.response.status_code": status }
      : undefined),
  };
}

/** Return the Junior user of the person who started the OAuth connection. */
async function resolveOAuthActorUserId(
  app: Pick<AppContext, "config" | "sql" | "state">,
  actor: SlackActor | WebActor,
): Promise<string | undefined> {
  // Dashboard sign-in verified the web actor email.
  const identityActor =
    actor.platform === "web" ? actor : await slackProfileActor(app, actor);
  const identityId = await resolveActorIdentityId(app, app.sql, identityActor);
  return identityId
    ? (await readIdentityById(app, identityId))?.user?.id
    : undefined;
}

/** Refresh a Slack actor with the profile Slack returns for that user. */
async function slackProfileActor(
  app: Pick<AppContext, "config">,
  actor: SlackActor,
): Promise<SlackActor> {
  const slackUserId = parseSlackUserId(actor.userId);
  if (!slackUserId) {
    throw new Error("OAuth Slack actor user id is invalid");
  }
  const profile = await lookupSlackUserProfile(app, slackUserId);
  return {
    platform: "slack",
    teamId: actor.teamId,
    userId: profile.id,
    ...(profile.real_name || profile.display_name
      ? { fullName: profile.real_name || profile.display_name }
      : undefined),
    ...(profile.name ? { userName: profile.name } : undefined),
    ...(profile.email ? { email: profile.email } : undefined),
  };
}

/**
 * Link a connected provider account to the person who connected it.
 *
 * The actor's user wins. A provider-verified email that matches exactly one
 * user links the account when the actor has no user, and is saved on the
 * identity when it matches the actor's user.
 */
async function linkOAuthAccountIdentity(
  app: Pick<AppContext, "config" | "sql" | "state">,
  args: {
    account: PluginProviderAccount;
    actor: SlackActor | WebActor;
    provider: string;
    verifiedEmails: string[];
  },
): Promise<void> {
  const executor = app.sql;
  const actorUserId = await resolveOAuthActorUserId(app, args.actor);
  const emailMatch = await findUserByVerifiedEmails(
    executor,
    args.verifiedEmails,
  );
  const userId = actorUserId ?? emailMatch?.userId;
  if (!userId) {
    throw new Error("OAuth account has no User to link");
  }
  const email = emailMatch?.userId === userId ? emailMatch.email : undefined;
  await upsertLinkedIdentity(app, executor, userId, {
    kind: "user",
    provider: args.provider,
    providerSubjectId: args.account.id,
    displayName: args.account.displayName,
    handle: args.account.handle ?? args.account.label,
    ...(email ? { email, emailVerified: true } : undefined),
  });
}

/** Queue the pending Turn, including a newer Turn that reused this auth link. */
async function wakeAuthorizedPluginTurn(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  stored: OAuthStatePayload,
  options: OAuthCallbackOptions,
): Promise<void> {
  if (
    !stored.resumeConversationId ||
    !stored.resumeSessionId ||
    !stored.destination
  )
    return;
  const conversation = coerceThreadState(
    await getPersistedThreadState(app, stored.resumeConversationId),
  );
  const pendingAuth = getThreadPendingAuth({
    conversation,
    kind: "plugin",
    provider: stored.provider,
    actorId: stored.userId,
    ...(stored.scope ? { scope: stored.scope } : undefined),
  });
  const turnId = pendingAuth?.sessionId ?? stored.resumeSessionId;
  await wakeAuthorizedTurn(
    app,
    {
      conversationId: stored.resumeConversationId,
      destination: stored.destination,
      turnId,
      kind: "plugin",
      provider: stored.provider,
      actorId: stored.userId,
      scope: stored.scope,
      authorizationId: authorizationId({
        kind: "plugin",
        provider: stored.provider,
        sessionId: turnId,
      }),
    },
    options.conversationWorkQueue,
  );
}

/** Complete provider authorization and queue any paused Slack Turn. */
export async function GET(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "sql"
    | "state"
    | "stores"
  >,
  request: Request,
  provider: string,
  waitUntil: WaitUntilFn,
  options: OAuthCallbackOptions,
): Promise<Response> {
  const localRelay = await relayLocalOAuthCallback(app, request);
  if (localRelay) {
    return localRelay;
  }
  const providerConfig = options.catalog.getOAuthConfig(provider);
  if (!providerConfig) {
    return htmlErrorResponse(
      options.botName,
      "Unknown provider",
      "The OAuth provider in this link is not recognized.",
      404,
    );
  }

  const providerLabel = formatProviderLabel(app, provider);
  const url = new URL(request.url);
  const errorParam = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (errorParam) {
    if (state) {
      const cleanupAdapter = app.state;
      await cleanupAdapter.delete(`oauth-state:${state}`);
    }

    if (errorParam === "access_denied") {
      return htmlErrorResponse(
        options.botName,
        "Authorization declined",
        `You declined the ${providerLabel} authorization request. Return to the conversation and connect your ${providerLabel} account again if you change your mind.`,
        400,
      );
    }
    return htmlErrorResponse(
      options.botName,
      "Authorization failed",
      `${providerLabel} returned an error: ${errorParam}. Return to the conversation and try again.`,
      400,
    );
  }

  if (!code || !state) {
    return htmlErrorResponse(
      options.botName,
      "Invalid request",
      "This authorization link is missing required parameters.",
      400,
    );
  }

  const stateAdapter = app.state;
  const stateKey = `oauth-state:${state}`;
  const stored = parseOAuthStatePayload(await stateAdapter.get(stateKey));
  if (!stored) {
    return htmlErrorResponse(
      options.botName,
      "Link expired",
      `This authorization link has expired (links are valid for 10 minutes). Return to the conversation and connect your ${providerLabel} account again to get a new link.`,
      400,
    );
  }

  if (stored.provider !== provider) {
    return htmlErrorResponse(
      options.botName,
      "Provider mismatch",
      "This authorization link does not match the expected provider.",
      400,
    );
  }

  await stateAdapter.delete(stateKey);

  const clientId = pluginEnvValue(app, providerConfig.clientIdEnv);
  const clientSecret = pluginEnvValue(app, providerConfig.clientSecretEnv);
  if (!clientId || !clientSecret) {
    return htmlErrorResponse(
      options.botName,
      "Configuration error",
      "OAuth client credentials are not configured on the server.",
      500,
    );
  }

  const baseUrl = app.config.deployment.baseUrl;
  if (!baseUrl) {
    return htmlErrorResponse(
      options.botName,
      "Configuration error",
      "The server cannot determine its base URL.",
      500,
    );
  }

  const redirectUri = `${baseUrl}${providerConfig.callbackPath}`;
  const requestedScope = stored.scope ?? providerConfig.scope;

  let tokenResponse: Response;
  try {
    const tokenRequest = buildOAuthTokenRequest({
      clientId,
      clientSecret,
      payload: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      },
      tokenAuthMethod: providerConfig.tokenAuthMethod,
      tokenExtraHeaders: providerConfig.tokenExtraHeaders,
    });
    tokenResponse = await fetch(providerConfig.tokenEndpoint, {
      method: "POST",
      headers: tokenRequest.headers,
      body: tokenRequest.body,
    });
  } catch {
    logWarn(
      "oauth.token_exchange.failed",
      oauthTokenErrorAttributes(provider, providerConfig.tokenEndpoint),
    );
    return htmlErrorResponse(
      options.botName,
      "Connection failed",
      "Failed to exchange the authorization code. Please try again.",
      500,
    );
  }

  if (!tokenResponse.ok) {
    logWarn(
      "oauth.token_exchange.failed",
      oauthTokenErrorAttributes(
        provider,
        providerConfig.tokenEndpoint,
        tokenResponse.status,
      ),
    );
    return htmlErrorResponse(
      options.botName,
      "Connection failed",
      "The token exchange with the provider failed. Please try again.",
      500,
    );
  }

  let parsedTokenResponse;
  let tokenData: Record<string, unknown>;
  try {
    tokenData = (await tokenResponse.json()) as Record<string, unknown>;
    parsedTokenResponse = parseOAuthTokenResponse(tokenData, requestedScope, {
      treatEmptyScopeAsUnreported: providerConfig.treatEmptyScopeAsUnreported,
    });
  } catch {
    logWarn(
      "oauth.token_exchange.failed",
      oauthTokenErrorAttributes(
        provider,
        providerConfig.tokenEndpoint,
        tokenResponse.status,
      ),
    );
    return htmlErrorResponse(
      options.botName,
      "Connection failed",
      "The provider returned an incomplete token response. Please try again.",
      500,
    );
  }

  if (!hasRequiredOAuthScope(parsedTokenResponse.scope, requestedScope)) {
    return htmlErrorResponse(
      options.botName,
      "Connection failed",
      `The ${providerLabel} authorization did not grant the required access. Return to the conversation and connect your ${providerLabel} account again.`,
      400,
    );
  }

  const userTokenStore = createUserTokenStore(app);
  let account: PluginProviderAccount | undefined;
  let verifiedEmails: string[] = [];
  try {
    const resolved = await resolvePluginOAuthAccount(app, {
      provider,
      tokenResponse: tokenData,
      tokens: parsedTokenResponse,
    });
    if (resolved) {
      // Verified emails only link the account. They are not stored with tokens.
      const { verifiedEmails: emails, ...rest } = resolved;
      account = rest;
      verifiedEmails = emails ?? [];
    }
  } catch {
    return htmlErrorResponse(
      options.botName,
      "Connection failed",
      `The connected ${providerLabel} account could not be verified. Please try again.`,
      500,
    );
  }
  await userTokenStore.set(stored.userId, provider, {
    ...parsedTokenResponse,
    ...(account ? { account } : undefined),
  });
  // Junior now holds this person's token. The provider account id and scope
  // let a reviewer match the grant to the provider's own audit log.
  logAudit("oauth.callback.completed", {
    "user.id": stored.userId,
    "app.actor.type": "user",
    "app.actor.id": stored.userId,
    "app.credential.provider": provider,
    ...(account
      ? { "app.credential.provider_account_id": account.id }
      : undefined),
    ...(parsedTokenResponse.scope
      ? { "app.credential.scope": parsedTokenResponse.scope }
      : undefined),
    ...(stored.resumeConversationId
      ? { "gen_ai.conversation.id": stored.resumeConversationId }
      : undefined),
  });
  const linkActor = stored.actor;
  if (
    account &&
    !isNativeIdentityProvider(provider) &&
    (linkActor.platform === "slack" || linkActor.platform === "web")
  ) {
    await runBestEffort(
      async () => {
        await linkOAuthAccountIdentity(app, {
          account,
          actor: linkActor,
          provider,
          verifiedEmails,
        });
      },
      "oauth.callback.identity_link.failed",
      { "app.credential.provider": provider },
    );
  }

  const resumeConversationId = stored.resumeConversationId;
  if (resumeConversationId) {
    await runBestEffort(
      async () => {
        await recordAuthenticationLinked(app, {
          conversationId: resumeConversationId,
          provider,
          actorId: stored.userId,
          providerLabel,
          ...(account?.label ? { accountLabel: account.label } : undefined),
          ...(stored.resumeSessionId
            ? {
                authorizationId: authorizationId({
                  kind: "plugin",
                  provider,
                  sessionId: stored.resumeSessionId,
                }),
                turnId: stored.resumeSessionId,
              }
            : undefined),
        });
      },
      "oauth.callback.authentication_event.failed",
      { "app.credential.provider": provider },
    );
  }

  // A core Turn that waits on this sign-in continues, and its reply is the
  // answer, so no "connected" notice posts.
  const { coreTurn } = stored;
  let resumesCoreTurn = false;
  if (coreTurn) {
    if (!options.engineCtx) {
      throw new Error(
        "The OAuth callback of a core Turn's sign-in needs an engine context.",
      );
    }
    resumesCoreTurn = await resumeSignInTurn(app, options.engineCtx, coreTurn, {
      kind: "plugin",
      provider,
      userId: stored.userId,
    });
  }
  if (coreTurn) {
    // From any Source, and also when the Turn ended: a Turn of this person
    // on the web can hold a prompt for this sign-in.
    await deleteWebAuthorization(app, {
      actorId: stored.userId,
      conversationId: coreTurn.conversationId,
    });
  }

  // Dashboard-started connections belong to a web actor with no App Home.
  const webActor = stored.actor.platform === "web";
  if (
    stored.destination?.platform !== "local" &&
    stored.source?.kind !== "web" &&
    !webActor
  ) {
    waitUntil(async () => {
      try {
        await publishAppHomeView(
          app,
          getSlackClient(app),
          stored.userId,
          userTokenStore,
        );
      } catch {
        // best effort
      }
    });
  }

  const resumesWebTurn = Boolean(
    stored.source?.kind === "web" &&
    stored.destination &&
    stored.resumeConversationId &&
    stored.resumeSessionId,
  );
  const resumesAgentTurn = Boolean(
    stored.destination?.platform !== "local" &&
    stored.resumeConversationId &&
    stored.resumeSessionId,
  );
  if (resumesWebTurn) {
    waitUntil(async () => {
      const turn = await getTurnRecord(
        app,
        stored.resumeConversationId!,
        stored.resumeSessionId!,
      );
      // Always clear the dashboard prompt. A superseded/abandoned turn must
      // not leave a stale connect banner after OAuth completes late.
      await deleteWebAuthorization(app, {
        actorId: stored.userId,
        conversationId: stored.resumeConversationId!,
      });
      if (!turn || turn.state !== "paused" || turn.resumeReason !== "auth") {
        return;
      }
      await recordAuthorizationCompleted(app, {
        conversationId: stored.resumeConversationId!,
        kind: "plugin",
        provider: stored.provider,
        actorId: stored.userId,
        authorizationId: authorizationId({
          kind: "plugin",
          provider: stored.provider,
          sessionId: stored.resumeSessionId!,
        }),
      });
      await wakePausedTurn(
        app,
        {
          conversationId: stored.resumeConversationId!,
          destination: stored.destination!,
          turnId: stored.resumeSessionId!,
          expectedVersion: turn.version,
        },
        options.conversationWorkQueue
          ? { queue: options.conversationWorkQueue }
          : undefined,
      );
    });
  } else if (resumesAgentTurn) {
    await wakeAuthorizedPluginTurn(app, stored, options);
  } else if (!resumesCoreTurn && stored.channelId && stored.threadTs) {
    const { channelId, threadTs } = stored;
    waitUntil(() =>
      // ast-grep-ignore: no-raw-slack-turn-post -- "Account connected" notice when no Turn resumes
      postSlackMessage(app, {
        channelId,
        threadTs,
        text: `Your ${providerLabel} account is now connected. You can start using ${providerLabel} commands.`,
      }),
    );
  }

  const { botName } = options;
  const continuesOnWeb =
    resumesWebTurn || (resumesCoreTurn && stored.source?.kind === "web");
  // Web Turns also have a local Destination.
  const nextStep = continuesOnWeb
    ? `Your request is continuing in ${botName}.`
    : stored.destination?.platform === "local" && stored.source?.kind !== "web"
      ? `Your request is continuing in the local ${botName} client.`
      : resumesAgentTurn || resumesCoreTurn
        ? "Your request is being processed in Slack."
        : undefined;
  const accountMessage = account?.label
    ? `Connected as ${account.label}.`
    : nextStep
      ? undefined
      : `Your ${providerLabel} account is connected.`;
  const statusMessage = [accountMessage, nextStep]
    .filter((part) => part !== undefined)
    .join(" ");
  const footerMessage =
    stored.destination?.platform === "local" || continuesOnWeb || webActor
      ? `You can close this tab and return to ${botName}.`
      : "You can close this tab and return to Slack.";
  const webConversationId =
    stored.source?.kind === "web"
      ? (coreTurn?.conversationId ?? stored.resumeConversationId)
      : undefined;
  const returnUrl = webConversationId
    ? getDashboardThreadLink(app, webConversationId)
    : webActor
      ? getDashboardSettingsLink(app)
      : undefined;
  return htmlCallbackResponse(
    escapeHtml(`${providerLabel} account connected`),
    escapeHtml(statusMessage),
    200,
    { botName, footerMessage: escapeHtml(footerMessage), returnUrl },
  );
}
