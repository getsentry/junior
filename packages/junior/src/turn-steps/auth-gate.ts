import { destinationSchema, type Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { isUserActor, type UserActor } from "@/chat/actor";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { credentialUserSubjectId } from "@/chat/credentials/context";
import { recordSignInTokens } from "@/chat/credentials/sign-in-tokens";
import { MCP_AUTH_SESSION_TTL_MS } from "@/chat/mcp/auth-store";
import {
  authorizationKindSchema,
  type AuthorizationKind,
} from "@/threads/history";
import { isPersonSource, turnBehavior } from "@/threads/kind-behavior";
import { recordAuthorizationRequested } from "@/threads/projection";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { createWebAuthorization } from "@/threads/web-authorization";
import {
  authorizationId,
  type OAuthAuthorization,
} from "@/chat/oauth-authorization";
import {
  formatProviderLabel,
  OAUTH_STATE_TTL_MS,
  startOAuthFlow,
} from "@/chat/oauth-flow";
import {
  OAUTH_LINK_REUSE_WINDOW_MS,
  wasOAuthBrowserRefusedSince,
} from "@/chat/oauth-gateway";
import {
  AUTH_WAIT_REASON_PREFIX,
  AuthorizationFlowDisabledError,
  mcpAuthRequiredProvider,
} from "@/chat/services/auth-pause";
import { buildAuthPauseResponse } from "@/chat/services/auth-pause-response";
import {
  pluginAuthRequiredSignal,
  pluginAuthTarget,
  PluginCredentialFailureError,
  privateLinkFailedMessage,
  unconfiguredOAuthFailure,
} from "@/chat/services/plugin-auth-orchestration";
import type { deliverSlackSignIn } from "@/chat/slack/oauth-private-delivery";
import { isToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolDefinition, ToolResult } from "@/core/tool";
import { findTurnPlace } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorThreads } from "@/db/schema";
import { addOutboxRows } from "@/core/turn/outbox";
import { writeSignInNotice } from "@/delivery/turn-notices";
import type { TurnMcp } from "./mcp";
import type { TurnRequester } from "./requester";
import {
  readTurnDestination,
  requestText,
  type TurnContextDeps,
} from "./turn-context";

export const SIGN_IN_WAIT_MS = Math.max(
  OAUTH_STATE_TTL_MS,
  MCP_AUTH_SESSION_TTL_MS,
);

function signInWait(reason: string): NonNullable<ToolResult["waits"]> {
  return { reason, untilMs: Date.now() + SIGN_IN_WAIT_MS };
}

export function signInWaitReason(
  kind: AuthorizationKind,
  provider: string,
  userId: string,
): string {
  return `${AUTH_WAIT_REASON_PREFIX}${kind}:${provider}:${userId}`;
}

export type SignInWaiter = {
  userId: string;
  actor: UserActor;
  source: Extract<Source, { kind: "slack" | "web" | "local" }>;
};

type McpPendingSignIn = NonNullable<ReturnType<TurnMcp["pendingSignIn"]>>;

export type SignInDeps = TurnContextDeps & {
  deliverSlackSignIn: typeof deliverSlackSignIn;
  localSignIn?: OAuthAuthorization | undefined;
};

function isSignInSource(
  { localSignIn }: Pick<SignInDeps, "localSignIn">,
  source: Source,
): source is SignInWaiter["source"] {
  return (
    isPersonSource(source) ||
    (source.kind === "local" && localSignIn !== undefined)
  );
}

export function signInAuthorization(
  deps: SignInDeps,
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  {
    actor,
    channelId,
    threadTs,
    userId,
  }: Pick<SignInWaiter, "actor" | "userId"> & {
    channelId: string | undefined;
    threadTs: string | undefined;
  },
): OAuthAuthorization {
  if (actor.platform === "web") {
    return createWebAuthorization(deps.app, {
      actorId: userId,
      threadId: turn.threadId,
      turnId: turn.turnId,
    });
  }
  if (actor.platform === "local" && deps.localSignIn) return deps.localSignIn;
  return {
    callback: "gateway",
    deliver: (request) =>
      deps.deliverSlackSignIn(deps.app, request, {
        channelId,
        threadTs,
        userId,
      }),
  };
}

export async function signInWaiter(
  deps: Pick<SignInDeps, "localSignIn">,
  { requester, credentialContext }: TurnRequester,
  waitsForSignIn: () => Promise<boolean>,
): Promise<SignInWaiter | undefined> {
  const { actor } = requester.payload;
  const userId = credentialUserSubjectId(credentialContext);
  if (
    userId === undefined ||
    !isUserActor(actor) ||
    !isSignInSource(deps, requester.source) ||
    !(await waitsForSignIn())
  ) {
    return undefined;
  }
  return { userId, actor, source: requester.source };
}

function callWaitResult(args: {
  providerLabel: string;
  reused: boolean;
  reason: string;
  details: ToolResult["details"];
}): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: `${args.providerLabel} needs the person to sign in. ${linkText(args.reused)}. The Turn waits up to a day for them to sign in. If the person writes again before they sign in and does not drop the request, call this tool again to keep waiting. After they sign in, call this tool again and answer their newest request.`,
      },
    ],
    details: args.details,
    waits: signInWait(args.reason),
  };
}

function sandboxWaitResult(
  result: ToolResult,
  args: { providerLabel: string; reused: boolean; reason: string },
): ToolResult {
  const label = args.providerLabel;
  return {
    ...withNote(
      result,
      `${label} needs the person to sign in: a request from the Sandbox had no ${label} access while this command ran, so the commands that used ${label} failed. ${linkText(args.reused)}. The Turn waits up to a day for them to sign in. If the person writes again before they sign in and does not drop the request, run one of those commands again to keep waiting. After they sign in, run the failed commands again and answer their newest request.`,
    ),
    waits: signInWait(args.reason),
  };
}

function linkText(reused: boolean): string {
  return reused
    ? "The private sign-in link that they already have still works"
    : "The runtime sent them a private sign-in link";
}

export function parseAuthWaitReason(
  reason: string,
): { kind: AuthorizationKind; provider: string } | undefined {
  if (!reason.startsWith(AUTH_WAIT_REASON_PREFIX)) return undefined;
  const [kind, provider, ...userId] = reason
    .slice(AUTH_WAIT_REASON_PREFIX.length)
    .split(":");
  const parsed = authorizationKindSchema.safeParse(kind);
  return parsed.success && provider && userId.length > 0
    ? { kind: parsed.data, provider }
    : undefined;
}

export function createAuthGate(
  deps: SignInDeps,
  turn: ClaimedTurn,
  turnRequester: TurnRequester,
  mcp: Pick<TurnMcp, "pendingSignIn">,
): (
  tool: ToolDefinition,
  kind: "sandbox" | "call",
  plugin?: string,
) => ToolDefinition {
  const { requester } = turnRequester;
  const links = new Map<string, Promise<SentLink | string>>();
  const notices = new Map<string, Promise<void>>();
  const mcpWait = async (
    { pause, waiter }: McpPendingSignIn,
    details: ToolResult["details"],
  ): Promise<ToolResult> => {
    const reason = signInWaitReason("mcp", pause.provider, waiter.userId);
    let notice = notices.get(reason);
    if (!notice) {
      notice = recordAuthPauseNotice(deps, turn, {
        actor: waiter.actor,
        link: {
          kind: "mcp",
          provider: pause.provider,
          expiresAtMs: pause.linkExpiresAtMs,
        },
        providerLabel: pause.providerLabel,
        request: pause.requestText,
      });
      notices.set(reason, notice);
    }
    await notice;
    return callWaitResult({
      providerLabel: pause.providerLabel,
      reused: pause.reused,
      reason,
      details,
    });
  };
  return (tool, kind, plugin) => {
    const failed = (result: ToolResult, text: string): ToolResult =>
      kind === "sandbox"
        ? withNote(result, text)
        : {
            content: [{ type: "text", text }],
            details: result.details,
            isError: true,
          };
    const pluginWait = async (result: ToolResult): Promise<ToolResult> => {
      const signal = pluginAuthRequiredSignal(result.details);
      if (!signal) {
        return result;
      }
      const target = pluginAuthTarget(deps.app, signal);
      if (target instanceof PluginCredentialFailureError) {
        return failed(result, target.message);
      }
      const waiter = await signInWaiter(deps, turnRequester, () =>
        waitsForSignIn(deps, turn.threadId),
      );
      if (
        !waiter &&
        !credentialUserSubjectId(turnRequester.credentialContext)
      ) {
        return failed(
          result,
          new AuthorizationFlowDisabledError("plugin", signal.provider).message,
        );
      }
      const unconfigured = unconfiguredOAuthFailure(
        deps.app,
        signal,
        target.provider,
      );
      if (unconfigured) {
        return failed(result, unconfigured.message);
      }
      if (!waiter || requester.payload.authorIsBot) {
        return failed(
          result,
          new AuthorizationFlowDisabledError("plugin", target.provider).message,
        );
      }
      const providerLabel = formatProviderLabel(deps.app, target.provider);
      const reason = signInWaitReason("plugin", target.provider, waiter.userId);
      let link = links.get(reason);
      if (!link) {
        link = sendPluginLink(deps, turn, {
          ...waiter,
          ...target,
          authorization: (place) =>
            signInAuthorization(deps, turn, { ...waiter, ...place }),
        }).then(async (sent) => {
          if (typeof sent !== "string") {
            await recordAuthPauseNotice(deps, turn, {
              actor: waiter.actor,
              link: {
                kind: "plugin",
                provider: target.provider,
                expiresAtMs: sent.expiresAtMs,
              },
              providerLabel,
              request: requestText([requester]),
            });
          }
          return sent;
        });
        links.set(reason, link);
      }
      const sent = await link;
      if (typeof sent === "string") {
        return failed(result, sent);
      }
      const wait = { providerLabel, reused: sent.reused, reason };
      return kind === "sandbox"
        ? sandboxWaitResult(result, wait)
        : callWaitResult({ ...wait, details: result.details });
    };
    return {
      ...tool,
      async execute(args, context) {
        let result: ToolResult;
        try {
          result = await tool.execute(args, context);
        } catch (error) {
          const signIn =
            plugin && isToolInputError(error)
              ? mcp.pendingSignIn(plugin)
              : undefined;
          if (!signIn) throw error;
          return await mcpWait(signIn, undefined);
        }
        const provider = mcpAuthRequiredProvider(result.details);
        if (!provider) {
          return await pluginWait(result);
        }
        const signIn = mcp.pendingSignIn(provider);
        return signIn ? await mcpWait(signIn, result.details) : result;
      },
    };
  };
}

function withNote(result: ToolResult, text: string): ToolResult {
  return {
    ...result,
    content: [...result.content, { type: "text", text }],
  };
}

async function recordAuthPauseNotice(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  args: {
    actor: UserActor;
    link: { kind: AuthorizationKind; provider: string; expiresAtMs: number };
    providerLabel: string;
    request: string;
  },
): Promise<void> {
  const { app, executor } = deps;
  const place = await findTurnPlace(deps, turn.turnId);
  if (
    !place ||
    destinationSchema.safeParse(place.destination).data?.platform !== "slack"
  ) {
    return;
  }
  const text = buildAuthPauseResponse(
    args.actor.platform === "slack" ? args.actor.userId : undefined,
    args.providerLabel,
    args.request || undefined,
  );
  await executor.transaction(async () => {
    const eventSeq = await writeSignInNotice(
      { executor, state: app.state },
      {
        botName: app.config.bot.name,
        threadId: turn.threadId,
        turnId: turn.turnId,
        link: args.link,
        text,
      },
    );
    await addOutboxRows({ executor }, turn, [{ eventSeq, ...place }]);
  });
}

async function waitsForSignIn(
  { executor }: TurnContextDeps,
  threadId: string,
): Promise<boolean> {
  const [conversation] = await executor
    .db()
    .select({
      kind: juniorThreads.kind,
      parentThreadId: juniorThreads.parentThreadId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  return turnBehavior({
    kind: conversation?.kind ?? "thread",
    hasParent: Boolean(conversation?.parentThreadId),
    personInput: true,
  }).waitsForSignIn;
}

type LinkTarget = SignInWaiter & {
  provider: string;
  scope?: string | undefined;
  authorization: (place: {
    channelId: string | undefined;
    threadTs: string | undefined;
  }) => OAuthAuthorization;
};

type SentLink = { reused: boolean; expiresAtMs: number };

export async function sendPluginLink(
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "threadId" | "turnId">,
  { userId, actor, source, provider, scope, authorization }: LinkTarget,
  { reuse = true }: { reuse?: boolean } = {},
): Promise<SentLink | string> {
  const id = authorizationId({
    kind: "plugin",
    provider,
    sessionId: turn.turnId,
  });
  let expiresAtMs = reuse
    ? (
        await reusableLink(deps, turn, {
          kind: "plugin",
          actorId: userId,
          provider,
          scope,
        })
      )?.expiresAtMs
    : undefined;
  const reused = expiresAtMs !== undefined;
  if (expiresAtMs === undefined) {
    expiresAtMs = Date.now() + OAUTH_STATE_TTL_MS;
    const { destination } = await readTurnDestination(deps, turn);
    const channelId =
      destination.platform === "slack" ? destination.channelId : undefined;
    const threadTs = source.kind === "slack" ? source.threadTs : undefined;
    const started = await startOAuthFlow(deps.app, provider, {
      actorId: userId,
      actor,
      destination,
      source,
      channelId,
      threadTs,
      ...(scope ? { scope } : undefined),
      coreTurn: { threadId: turn.threadId, turnId: turn.turnId },
      authorization: authorization({ channelId, threadTs }),
    });
    if (!started.ok) {
      return started.error;
    }
    if (!started.delivery) {
      return privateLinkFailedMessage(formatProviderLabel(deps.app, provider));
    }
  }
  await recordSignInTokens(
    deps.app,
    { turnId: turn.turnId, kind: "plugin", provider, userId },
    (await createUserTokenStore(deps.app).get(userId, provider))?.accessToken,
  );
  await recordAuthorizationRequested(deps.app, {
    threadId: turn.threadId,
    kind: "plugin",
    provider,
    actorId: userId,
    authorizationId: id,
    delivery: reused ? "private_link_reused" : "private_link_sent",
    link: {
      turnId: turn.turnId,
      ...(scope ? { scope } : undefined),
      expiresAtMs,
    },
  });
  return { reused, expiresAtMs };
}

export async function reusableLink(
  { app, executor }: TurnContextDeps,
  turn: Pick<ClaimedTurn, "threadId" | "turnId">,
  target: {
    kind: AuthorizationKind;
    actorId: string;
    provider: string;
    scope?: string | undefined;
  },
): Promise<{ expiresAtMs: number; authSessionId?: string } | undefined> {
  const id = authorizationId({
    kind: target.kind,
    provider: target.provider,
    sessionId: turn.turnId,
  });
  const store = createSqlThreadEventStore(executor, app.state);
  const [events, completions] = await Promise.all([
    store.loadEventsOfType(turn.threadId, "authorization_requested"),
    store.loadEventsOfType(turn.threadId, "authorization_completed"),
  ]);
  const sent = events
    .flatMap(({ data, createdAtMs }) =>
      data.type === "authorization_requested" &&
      data.authorizationId === id &&
      data.actorId === target.actorId &&
      data.expiresAtMs !== undefined
        ? [{ createdAtMs, data, expiresAtMs: data.expiresAtMs }]
        : [],
    )
    .at(-1);
  if (
    !sent ||
    sent.data.scope !== target.scope ||
    sent.createdAtMs + OAUTH_LINK_REUSE_WINDOW_MS <= Date.now() ||
    (await wasOAuthBrowserRefusedSince(
      app,
      { credentialUserId: target.actorId, provider: target.provider },
      sent.createdAtMs,
    ))
  ) {
    return undefined;
  }
  const used = completions.some(
    ({ data, createdAtMs }) =>
      data.type === "authorization_completed" &&
      data.authorizationId === id &&
      createdAtMs >= sent.createdAtMs,
  );
  return used
    ? undefined
    : {
        expiresAtMs: sent.expiresAtMs,
        ...(sent.data.authSessionId
          ? { authSessionId: sent.data.authSessionId }
          : undefined),
      };
}
