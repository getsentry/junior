import { destinationSchema, type Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { isUserActor, type UserActor } from "@/chat/actor";
import { credentialUserSubjectId } from "@/chat/credentials/context";
import {
  authorizationKindSchema,
  type AuthorizationKind,
} from "@/threads/history";
import { isPersonSource, turnBehavior } from "@/threads/kind-behavior";
import { recordAuthorizationRequested } from "@/threads/projection";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { createWebAuthorization } from "@/threads/web-authorization";
import { authorizationId } from "@/chat/oauth-authorization";
import {
  formatProviderLabel,
  OAUTH_STATE_TTL_MS,
  startOAuthFlow,
} from "@/chat/oauth-flow";
import {
  AUTH_WAIT_REASON_PREFIX,
  AuthorizationFlowDisabledError,
} from "@/chat/services/auth-pause";
import { buildAuthPauseResponse } from "@/chat/services/auth-pause-response";
import { canReusePendingAuthLink } from "@/chat/services/pending-auth";
import {
  pluginAuthRequiredSignal,
  pluginAuthTarget,
  PluginCredentialFailureError,
  privateLinkFailedMessage,
  unconfiguredOAuthFailure,
} from "@/chat/services/plugin-auth-orchestration";
import { logException } from "@/chat/logging";
import type { ToolDefinition, ToolResult } from "@/core/tool";
import { findTurnPlace } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorThreads } from "@/db/schema";
import { createSlackSender } from "@/delivery/slack";
import type { TurnRequester } from "./requester";
import {
  readTurnDestination,
  requestText,
  type TurnContextDeps,
} from "./turn-context";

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
  source: Extract<Source, { kind: "slack" | "web" }>;
};

export async function signInWaiter(
  { requester, credentialContext }: TurnRequester,
  waitsForSignIn: () => Promise<boolean>,
): Promise<SignInWaiter | undefined> {
  const { actor } = requester.payload;
  const userId = credentialUserSubjectId(credentialContext);
  if (
    userId === undefined ||
    !isUserActor(actor) ||
    !isPersonSource(requester.source) ||
    !(await waitsForSignIn())
  ) {
    return undefined;
  }
  return { userId, actor, source: requester.source };
}

export async function signInWaitResult(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  args: {
    actor: UserActor;
    providerLabel: string;
    request: string;
    reused: boolean;
    reason: string;
    details: ToolResult["details"];
  },
): Promise<ToolResult> {
  const { providerLabel: label } = args;
  await postAuthPauseNotice(deps, turn, args);
  return {
    content: [
      {
        type: "text",
        text: `${label} needs the person to sign in. ${args.reused ? "The private sign-in link that they already have still works" : "The runtime sent them a private sign-in link"}. The Turn waits until they sign in. If the person writes again before they sign in and does not drop the request, call this tool again to keep waiting. After they sign in, call this tool again and answer their newest request.`,
      },
    ],
    details: args.details,
    waits: { reason: args.reason },
  };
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

export function withAuthGate(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  turnRequester: TurnRequester,
  tool: ToolDefinition,
): ToolDefinition {
  const { requester } = turnRequester;
  return {
    ...tool,
    async execute(args, context) {
      const result = await tool.execute(args, context);
      const signal = pluginAuthRequiredSignal(result.details);
      if (!signal) {
        return result;
      }
      const target = pluginAuthTarget(deps.app, signal);
      if (target instanceof PluginCredentialFailureError) {
        return failed(result, target.message);
      }
      const waiter = await signInWaiter(turnRequester, () =>
        waitsForSignIn(deps, turn.conversationId),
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
      const link = await sendLink(deps, turn, { ...waiter, ...target });
      if (typeof link === "string") {
        return failed(result, link);
      }
      return await signInWaitResult(deps, turn, {
        actor: waiter.actor,
        providerLabel: formatProviderLabel(deps.app, target.provider),
        request: requestText([requester]),
        reused: link.reused,
        reason: signInWaitReason("plugin", target.provider, waiter.userId),
        details: result.details,
      });
    },
  };
}

async function postAuthPauseNotice(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  args: { actor: UserActor; providerLabel: string; request: string },
): Promise<void> {
  const place = await findTurnPlace(deps, turn.turnId);
  const destination = destinationSchema.safeParse(place?.destination).data;
  if (destination?.platform !== "slack") {
    return;
  }
  const text = buildAuthPauseResponse(
    args.actor.platform === "slack" ? args.actor.userId : undefined,
    args.providerLabel,
    args.request || undefined,
  );
  const send = createSlackSender(deps.app, {
    getSlackAdapter: () => deps.app.slackAdapter(),
  });
  try {
    await send({ conversationId: turn.conversationId, destination, text });
  } catch (error) {
    logException(error, "slack.auth_pause.notice_post.failed", {
      "app.slack.reply_stage": "thread_reply_auth_pause_notice",
      "gen_ai.conversation.id": turn.conversationId,
    });
  }
}

function failed(result: ToolResult, text: string): ToolResult {
  return {
    content: [{ type: "text", text }],
    details: result.details,
    isError: true,
  };
}

async function waitsForSignIn(
  { executor }: TurnContextDeps,
  conversationId: string,
): Promise<boolean> {
  const [conversation] = await executor
    .db()
    .select({
      kind: juniorThreads.kind,
      parentConversationId: juniorThreads.parentConversationId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId));
  return turnBehavior({
    kind: conversation?.kind ?? "thread",
    hasParent: Boolean(conversation?.parentConversationId),
    personInput: true,
  }).waitsForSignIn;
}

type LinkTarget = SignInWaiter & { provider: string; scope?: string };

async function sendLink(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  { userId, actor, source, provider, scope }: LinkTarget,
): Promise<{ reused: boolean } | string> {
  const id = authorizationId({
    kind: "plugin",
    provider,
    sessionId: turn.turnId,
  });
  let expiresAtMs = await reusableLinkExpiry(deps, turn, id, {
    actorId: userId,
    provider,
    scope,
  });
  const reused = expiresAtMs !== undefined;
  if (expiresAtMs === undefined) {
    expiresAtMs = Date.now() + OAUTH_STATE_TTL_MS;
    const { destination } = await readTurnDestination(deps, turn);
    const started = await startOAuthFlow(deps.app, provider, {
      actorId: userId,
      actor,
      destination,
      source,
      channelId:
        destination.platform === "slack" ? destination.channelId : undefined,
      threadTs: source.kind === "slack" ? source.threadTs : undefined,
      ...(scope ? { scope } : undefined),
      coreTurn: { conversationId: turn.conversationId, turnId: turn.turnId },
      authorization:
        actor.platform === "web"
          ? createWebAuthorization(deps.app, {
              actorId: userId,
              conversationId: turn.conversationId,
              turnId: turn.turnId,
            })
          : undefined,
    });
    if (!started.ok) {
      return started.error;
    }
    if (!started.delivery) {
      return privateLinkFailedMessage(formatProviderLabel(deps.app, provider));
    }
  }
  await recordAuthorizationRequested(deps.app, {
    conversationId: turn.conversationId,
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
  return { reused };
}

async function reusableLinkExpiry(
  { app, executor }: TurnContextDeps,
  turn: ClaimedTurn,
  id: string,
  pending: { actorId: string; provider: string; scope: string | undefined },
): Promise<number | undefined> {
  const store = createSqlThreadEventStore(executor, app.state);
  const [events, completions] = await Promise.all([
    store.loadEventsOfType(turn.conversationId, "authorization_requested"),
    store.loadEventsOfType(turn.conversationId, "authorization_completed"),
  ]);
  const sent = events
    .flatMap(({ data, createdAtMs }) =>
      data.type === "authorization_requested" &&
      data.authorizationId === id &&
      data.expiresAtMs !== undefined
        ? [{ createdAtMs, expiresAtMs: data.expiresAtMs, scope: data.scope }]
        : [],
    )
    .at(-1);
  const used = completions.some(
    ({ data, createdAtMs }) =>
      data.type === "authorization_completed" &&
      data.authorizationId === id &&
      sent !== undefined &&
      createdAtMs >= sent.createdAtMs,
  );
  const { scope, ...target } = pending;
  return sent &&
    !used &&
    canReusePendingAuthLink({
      kind: "plugin",
      ...target,
      ...(scope ? { scope } : undefined),
      sessionId: turn.turnId,
      pendingAuth: {
        kind: "plugin",
        ...target,
        ...(sent.scope ? { scope: sent.scope } : undefined),
        sessionId: turn.turnId,
        linkSentAtMs: sent.createdAtMs,
      },
    })
    ? sent.expiresAtMs
    : undefined;
}
