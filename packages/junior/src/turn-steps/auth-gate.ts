// When a sandbox call of a core Turn returns main's `auth_required` signal,
// the host decides from the Turn requester what the Turn does. A person in a
// Conversation that waits for sign-in gets main's private link, and the Turn
// waits on `auth:<kind>:<provider>` until the link expires. Any other
// requester, such as a dispatch or a child agent, gets main's failed result.
import { destinationSchema, type Source } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { isUserActor, type UserActor } from "@/chat/actor";
import { credentialUserSubjectId } from "@/chat/credentials/context";
import {
  authorizationKindSchema,
  type AuthorizationKind,
} from "@/chat/conversations/history";
import {
  isPersonSource,
  turnBehavior,
} from "@/chat/conversations/kind-behavior";
import { recordAuthorizationRequested } from "@/chat/conversations/projection";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { createWebAuthorization } from "@/chat/conversations/web-authorization";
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
import { juniorConversations } from "@/db/schema";
import { createSlackSender } from "@/delivery/slack";
import type { TurnRequester } from "./requester";
import {
  readTurnDestination,
  requestText,
  type TurnContextDeps,
} from "./turn-context";

/**
 * The wait reason of a sign-in by one credential user. It names no Turn, so
 * that person's newer Turn on the same provider waits on the same reason, and
 * another person's sign-in waits on its own.
 */
export function signInWaitReason(
  kind: AuthorizationKind,
  provider: string,
  userId: string,
): string {
  return `${AUTH_WAIT_REASON_PREFIX}${kind}:${provider}:${userId}`;
}

/** Who a sign-in link goes to, when the Turn can wait for it. */
export type SignInWaiter = {
  userId: string;
  actor: UserActor;
  source: Extract<Source, { kind: "slack" | "web" }>;
};

/**
 * Main's rule for a Turn that can wait for a sign-in: a person's Turn, with
 * their credentials, where `waitsForSignIn` allows it.
 */
export async function signInWaiter(
  { requester, credentialContext }: TurnRequester,
  waitsForSignIn: () => Promise<boolean>,
): Promise<SignInWaiter | undefined> {
  const { actor } = requester.payload;
  // The link goes to the user whose credentials the Turn acts with.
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

/**
 * Posts main's thread notice and gives the result of a call that waits for
 * the person's sign-in: it waits on `reason` until the link expires. A
 * message that wakes the Turn joins it, so the result tells the model to keep
 * the request open until the sign-in, as main's supersede does.
 */
export async function signInWaitResult(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  args: {
    actor: UserActor;
    providerLabel: string;
    request: string;
    reused: boolean;
    reason: string;
    untilMs: number;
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
    waits: { reason: args.reason, untilMs: args.untilMs },
  };
}

/** The kind and provider of a sign-in wait reason, else undefined. */
export function parseAuthWaitReason(
  reason: string,
): { kind: AuthorizationKind; provider: string } | undefined {
  if (!reason.startsWith(AUTH_WAIT_REASON_PREFIX)) return undefined;
  // Provider names have no `:`; the user id after them may.
  const [kind, provider, ...userId] = reason
    .slice(AUTH_WAIT_REASON_PREFIX.length)
    .split(":");
  const parsed = authorizationKindSchema.safeParse(kind);
  return parsed.success && provider && userId.length > 0
    ? { kind: parsed.data, provider }
    : undefined;
}

/**
 * Wraps `tool`: when its result has an `auth_required` signal, the gate
 * gives the result instead.
 */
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
      // Main turns interactive auth off for a Turn that cannot wait and for a
      // bot author, so the sign-in fails with main's text. With no credential
      // user, main names the signal's provider before its OAuth app check.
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
        untilMs: link.expiresAtMs,
        details: result.details,
      });
    },
  };
}

// Main's thread notice of a Turn that waits for sign-in. As main's, it goes
// only to the Turn's Slack thread through the reply sender, it is not stored,
// and a failed post leaves the wait as it is.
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

// Main's rule: a Turn waits for a sign-in only when its Conversation kind
// lets a person's Turn wait. A child agent's Turn never does.
async function waitsForSignIn(
  { executor }: TurnContextDeps,
  conversationId: string,
): Promise<boolean> {
  const [conversation] = await executor
    .db()
    .select({
      kind: juniorConversations.kind,
      parentConversationId: juniorConversations.parentConversationId,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  return turnBehavior({
    kind: conversation?.kind ?? "thread",
    hasParent: Boolean(conversation?.parentConversationId),
    personInput: true,
  }).waitsForSignIn;
}

type LinkTarget = SignInWaiter & { provider: string; scope?: string };

/**
 * Sends the person a private sign-in link, or keeps the one that this Turn
 * sent within main's reuse window, and records the request. Gives the link's
 * expiry, or the text of why no private link could go out.
 */
async function sendLink(
  deps: TurnContextDeps,
  turn: ClaimedTurn,
  { userId, actor, source, provider, scope }: LinkTarget,
): Promise<{ expiresAtMs: number; reused: boolean } | string> {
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
  return { expiresAtMs, reused };
}

// The expiry of the newest link of this request, when main's reuse window
// still covers it.
async function reusableLinkExpiry(
  { app, executor }: TurnContextDeps,
  turn: ClaimedTurn,
  id: string,
  pending: { actorId: string; provider: string; scope: string | undefined },
): Promise<number | undefined> {
  const store = createSqlConversationEventStore(executor, app.state);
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
  // The link of a completed request was used, and its state is gone.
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
