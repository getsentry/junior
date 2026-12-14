/**
 * MCP OAuth callback handler.
 *
 * Public signed callbacks relay to the owning CLI. The loopback callback
 * finalizes local MCP authorization and leaves continuation to that CLI.
 * Slack callbacks save authorization readiness and wake the conversation
 * worker. Only that worker can change agent history or resume the Turn.
 */
import type { AppContext } from "@/app/context-types";
import { acquireActiveLock } from "@/chat/state/locks";
import { coerceThreadState } from "@/chat/state/thread";

import {
  deleteMcpAuthSession,
  getMcpAuthSession,
  getMcpStoredOAuthCredentials,
  putMcpStoredOAuthCredentials,
  type McpAuthSessionState,
} from "@/chat/mcp/auth-store";
import { finalizeMcpAuthorization } from "@/chat/mcp/oauth";
import { getMcpProviderErrorAttributes } from "@/chat/mcp/errors";
import { logAudit, logException } from "@/chat/logging";

import { getPersistedThreadState } from "@/chat/runtime/thread-state";

import { getThreadPendingAuth } from "@/chat/services/pending-auth";
import { getTurnRecord } from "@/chat/task-execution/checkpoint";
import {
  recordAuthenticationLinked,
  recordAuthorizationCompleted,
} from "@/threads/projection";
import { authorizationId } from "@/chat/oauth-authorization";
import { formatProviderLabel } from "@/chat/oauth-flow";

import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  wakeAuthorizedTurn,
  wakePausedTurn,
} from "@/chat/task-execution/turn-wake";

import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { htmlCallbackResponse } from "@/handlers/oauth-html";
import type { WaitUntilFn } from "@/handlers/types";

import { relayLocalOAuthCallback } from "@/chat/local/oauth-relay";
import { deleteWebAuthorization } from "@/threads/web-authorization";
import {
  readSignInAttempt,
  resumeSignInTurn,
} from "@/turn-steps/auth-callback";
import type { HostEngineContext } from "@/turn-steps/engine-context";

function callbackPages(botName: string) {
  return {
    missing_state: {
      title: "Authorization failed",
      message: "Missing state parameter.",
      status: 400,
    },
    provider_error: {
      title: "Authorization failed",
      message: "The provider returned an authorization error.",
      status: 400,
    },
    missing_code: {
      title: "Authorization failed",
      message: "Missing code parameter.",
      status: 400,
    },
    expired: {
      title: "Authorization expired",
      message: `This authorization link is no longer active. Return to ${botName} and retry the original request.`,
      status: 400,
    },
    connected: {
      title: "Authorization complete",
      message: `Your MCP access is connected. The request that asked for it no longer waits, so ask ${botName} again when you need it.`,
      status: 200,
    },
    success: {
      title: "Authorization complete",
      message: `Your MCP access is connected. ${botName} will continue the paused request.`,
      status: 200,
    },
    failure: {
      title: "Authorization failed",
      message: `${botName} could not finish the authorization callback. Return to ${botName} and retry the original request.`,
      status: 500,
    },
  } as const;
}

interface McpOAuthCallbackOptions {
  /** The bot name, which brands the callback page. */
  botName: string;
  /** Queue used to wake parked turns after authorization completes. */
  conversationWorkQueue?: ThreadWorkQueue;
  /** Continues a core Turn that waits on the sign-in. */
  engineCtx?: HostEngineContext;
}

class McpOAuthAttemptExpiredError extends Error {
  constructor() {
    super("MCP OAuth authorization attempt is no longer current");
    this.name = "McpOAuthAttemptExpiredError";
  }
}

function htmlResponse(
  botName: string,
  kind: keyof ReturnType<typeof callbackPages>,
  options?: { local?: boolean; returnUrl?: string | undefined },
): Response {
  const pages = callbackPages(botName);
  const page =
    kind === "success" && options?.local
      ? {
          ...pages.success,
          message: `Your MCP access is connected. ${botName} will continue the paused request in the local client.`,
        }
      : pages[kind];
  const footerMessage =
    (kind === "success" || kind === "connected") && !options?.local
      ? `You can close this tab and return to ${botName}.`
      : undefined;
  return htmlCallbackResponse(page.title, page.message, page.status, {
    botName,
    footerMessage,
    returnUrl: options?.returnUrl,
  });
}

/** Queue the exact MCP authorization attempt without changing thread state. */
async function wakeAuthorizedMcpTurn(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  args: {
    authSession: McpAuthSessionState;
    provider: string;
    queue?: ThreadWorkQueue | undefined;
  },
): Promise<void> {
  const { authSession, provider } = args;
  if (!authSession.destination) return;

  await wakeAuthorizedTurn(
    app,
    {
      conversationId: authSession.conversationId,
      destination: authSession.destination,
      turnId: authSession.sessionId,
      kind: "mcp",
      provider,
      actorId: authSession.userId,
      authSessionId: authSession.authSessionId,
      configuration: authSession.configuration,
      toolChannelId: authSession.toolChannelId,
      authorizationId: authorizationId({
        kind: "mcp",
        provider,
        sessionId: authSession.sessionId,
      }),
    },
    args.queue,
  );
}

/**
 * How one sign-in attempt relates to its Conversation. `waiting`: the request
 * that sent the link still waits for it. `ended`: that request no longer
 * waits, for example because a person stopped it. The sign-in still saves
 * the credential for later requests. `expired`: a newer attempt replaced this
 * one, or it has no Conversation.
 */
type McpAuthorizationAttempt = "waiting" | "ended" | "expired";

async function readMcpAuthorizationAttempt(
  app: Pick<AppContext, "state">,
  authSession: McpAuthSessionState,
  provider: string,
  engineCtx: HostEngineContext | undefined,
): Promise<McpAuthorizationAttempt> {
  if (authSession.coreTurn) {
    return await readSignInAttempt(
      coreEngineContext(engineCtx),
      authSession.coreTurn,
      {
        kind: "mcp",
        provider,
        userId: authSession.userId,
        authSessionId: authSession.authSessionId,
      },
    );
  }
  const conversationId = mcpThreadId(authSession);
  if (!conversationId) {
    return "expired";
  }

  const currentState = await getPersistedThreadState(app, conversationId);
  const conversation = coerceThreadState(currentState);
  const pendingAuth = getThreadPendingAuth({
    conversation,
    kind: "mcp",
    provider,
    actorId: authSession.userId,
  });
  if (!pendingAuth) {
    return "ended";
  }
  return pendingAuth.authSessionId === authSession.authSessionId &&
    pendingAuth.sessionId === authSession.sessionId
    ? "waiting"
    : "expired";
}

function coreEngineContext(
  engineCtx: HostEngineContext | undefined,
): HostEngineContext {
  if (!engineCtx) {
    throw new Error(
      "The MCP OAuth callback of a core Turn's sign-in needs an engine context.",
    );
  }
  return engineCtx;
}

function mcpThreadId(authSession: McpAuthSessionState): string | undefined {
  if (authSession.coreTurn) {
    return authSession.coreTurn.conversationId;
  }
  if (
    authSession.destination?.platform === "local" ||
    authSession.source?.kind === "web"
  ) {
    return authSession.conversationId;
  }
  if (authSession.channelId && authSession.threadTs) {
    return `slack:${authSession.channelId}:${authSession.threadTs}`;
  }
  return undefined;
}

/** Commit one shared credential mutation only while no newer attempt replaced this one. */
async function runCurrentMcpCredentialMutation<T>(
  app: Pick<AppContext, "state">,
  authSession: McpAuthSessionState,
  provider: string,
  mutation: () => Promise<T>,
  engineCtx: HostEngineContext | undefined,
): Promise<T> {
  const conversationId = mcpThreadId(authSession);
  if (!conversationId) {
    throw new McpOAuthAttemptExpiredError();
  }

  const stateAdapter = app.state;
  await stateAdapter.connect();
  const lock = await acquireActiveLock(stateAdapter, conversationId);
  if (!lock) {
    throw new Error(
      `Could not acquire MCP OAuth callback lock for ${conversationId}`,
    );
  }
  try {
    if (
      (await readMcpAuthorizationAttempt(
        app,
        authSession,
        provider,
        engineCtx,
      )) === "expired"
    ) {
      throw new McpOAuthAttemptExpiredError();
    }
    return await mutation();
  } finally {
    await stateAdapter.releaseLock(lock);
  }
}

/** Exchange MCP credentials and queue the authorized Turn before reporting success. */
export async function GET(
  app: Pick<
    AppContext,
    "catalog" | "config" | "queue" | "sql" | "state" | "stores"
  >,
  request: Request,
  provider: string,
  waitUntil: WaitUntilFn,
  options: McpOAuthCallbackOptions,
): Promise<Response> {
  const localRelay = await relayLocalOAuthCallback(app, request);
  if (localRelay) {
    return localRelay;
  }
  const url = new URL(request.url);
  const state = url.searchParams.get("state")?.trim();
  const code = url.searchParams.get("code")?.trim();
  const error = url.searchParams.get("error")?.trim();

  if (!state) {
    return htmlResponse(options.botName, "missing_state");
  }
  if (error) {
    // Provider denied or failed auth. Clear client/discovery only while this
    // attempt still owns the conversation lock, matching success-path writes.
    try {
      const pendingSession = await getMcpAuthSession(app, state);
      if (pendingSession && pendingSession.provider === provider) {
        try {
          await runCurrentMcpCredentialMutation(
            app,
            pendingSession,
            provider,
            async () => {
              const credentials = await getMcpStoredOAuthCredentials(
                app,
                pendingSession.userId,
                provider,
              );
              if (
                !credentials?.clientInformation &&
                !credentials?.discoveryState
              ) {
                return;
              }
              const nextCredentials = credentials.tokens
                ? { tokens: credentials.tokens }
                : {};
              await putMcpStoredOAuthCredentials(
                app,
                pendingSession.userId,
                provider,
                nextCredentials,
              );
            },
            options.engineCtx,
          );
        } catch (cleanupError) {
          if (!(cleanupError instanceof McpOAuthAttemptExpiredError)) {
            logException(
              cleanupError,
              "mcp.oauth_callback.provider_error_cleanup.failed",
              { "app.credential.provider": provider },
            );
          }
        }
        await deleteMcpAuthSession(app, pendingSession.authSessionId);
      }
    } catch (cleanupError) {
      logException(
        cleanupError,
        "mcp.oauth_callback.provider_error_cleanup.failed",
        {
          "app.credential.provider": provider,
        },
      );
    }
    return htmlResponse(options.botName, "provider_error");
  }
  if (!code) {
    return htmlResponse(options.botName, "missing_code");
  }

  try {
    const pendingSession = await getMcpAuthSession(app, state);
    const attempt =
      pendingSession?.provider === provider
        ? await readMcpAuthorizationAttempt(
            app,
            pendingSession,
            provider,
            options.engineCtx,
          )
        : "expired";
    if (!pendingSession || attempt === "expired") {
      if (pendingSession) {
        await deleteMcpAuthSession(app, pendingSession.authSessionId);
      }
      return htmlResponse(options.botName, "expired");
    }

    const authSession = await finalizeMcpAuthorization(
      app,
      provider,
      state,
      code,
      async (mutation) =>
        await runCurrentMcpCredentialMutation(
          app,
          pendingSession,
          provider,
          mutation,
          options.engineCtx,
        ),
    );
    // Junior now holds this person's MCP token for the provider.
    logAudit("mcp.oauth_callback.completed", {
      "user.id": authSession.userId,
      "app.actor.type": "user",
      "app.actor.id": authSession.userId,
      "app.credential.provider": provider,
      "gen_ai.conversation.id": authSession.conversationId,
    });
    let providerLabel: string | undefined;
    try {
      providerLabel = formatProviderLabel(app, provider);
    } catch {
      providerLabel = undefined;
    }
    try {
      await recordAuthenticationLinked(app, {
        conversationId: authSession.conversationId,
        provider,
        actorId: authSession.userId,
        authorizationId: authorizationId({
          kind: "mcp",
          provider,
          sessionId: authSession.sessionId,
        }),
        turnId: authSession.sessionId,
        ...(providerLabel ? { providerLabel } : undefined),
      });
    } catch (error) {
      logException(error, "mcp.oauth_callback.authentication_event.failed", {
        "app.credential.provider": provider,
      });
    }
    try {
      await deleteMcpAuthSession(app, authSession.authSessionId);
    } catch (cleanupError) {
      logException(cleanupError, "mcp.oauth_callback.session_cleanup.failed", {
        "app.credential.provider": provider,
      });
    }

    const { coreTurn } = authSession;
    if (coreTurn) {
      // As on a plugin's sign-in, the core Turns that it covers continue,
      // and a web prompt for it clears even when its Turn ended.
      await resumeSignInTurn(
        app,
        coreEngineContext(options.engineCtx),
        coreTurn,
        {
          kind: "mcp",
          provider,
          userId: authSession.userId,
          authSessionId: authSession.authSessionId,
        },
      );
      await deleteWebAuthorization(app, {
        actorId: authSession.userId,
        conversationId: coreTurn.conversationId,
      });
    } else if (authSession.source?.kind === "web" && authSession.destination) {
      waitUntil(async () => {
        const turn = await getTurnRecord(
          app,
          authSession.conversationId,
          authSession.sessionId,
        );
        // Always clear the dashboard prompt. A superseded/abandoned turn must
        // not leave a stale connect banner after OAuth completes late.
        await deleteWebAuthorization(app, {
          actorId: authSession.userId,
          conversationId: authSession.conversationId,
        });
        if (!turn || turn.state !== "paused" || turn.resumeReason !== "auth") {
          return;
        }
        await recordAuthorizationCompleted(app, {
          conversationId: authSession.conversationId,
          kind: "mcp",
          provider,
          actorId: authSession.userId,
          authorizationId: authorizationId({
            kind: "mcp",
            provider,
            sessionId: authSession.sessionId,
          }),
        });
        await wakePausedTurn(
          app,
          {
            conversationId: authSession.conversationId,
            destination: authSession.destination!,
            turnId: authSession.sessionId,
            expectedVersion: turn.version,
          },
          options.conversationWorkQueue
            ? { queue: options.conversationWorkQueue }
            : undefined,
        );
      });
    } else if (authSession.destination?.platform !== "local") {
      await wakeAuthorizedMcpTurn(app, {
        authSession,
        queue: options.conversationWorkQueue,
        provider,
      });
    }

    const returnUrl =
      authSession.source?.kind === "web"
        ? getDashboardThreadLink(
            app,
            coreTurn?.conversationId ?? authSession.conversationId,
          )
        : undefined;
    if (attempt === "ended") {
      return htmlResponse(options.botName, "connected", { returnUrl });
    }
    return htmlResponse(options.botName, "success", {
      returnUrl,
      // Web roots keep a local destination for conversation-only delivery.
      // Only the CLI path should get the local-client success copy.
      local:
        authSession.destination?.platform === "local" &&
        authSession.source?.kind !== "web",
    });
  } catch (callbackError) {
    if (callbackError instanceof McpOAuthAttemptExpiredError) {
      await deleteMcpAuthSession(app, state);
      return htmlResponse(options.botName, "expired");
    }
    logException(callbackError, "mcp.oauth_callback.failed", {
      "app.credential.provider": provider,
      ...getMcpProviderErrorAttributes(callbackError),
    });
    return htmlResponse(options.botName, "failure");
  }
}
