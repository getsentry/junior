// When a sandbox call of a core Turn returns main's `auth_required` signal,
// the host decides from the Turn requester what the Turn does. A person in a
// Conversation that waits for sign-in gets main's private link, and the Turn
// waits on `auth:<kind>:<provider>` until the link expires. Any other
// requester, such as a dispatch or a child agent, gets main's blocked result.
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
  missingAuthorizationReason,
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
 * The wait reason of a plugin sign-in by one credential user. It names no
 * Turn, so that person's newer Turn on the same provider waits on the same
 * reason, and another person's sign-in waits on its own.
 */
export function pluginWaitReason(provider: string, userId: string): string {
  return `${AUTH_WAIT_REASON_PREFIX}plugin:${provider}:${userId}`;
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
  { requester, credentialContext }: TurnRequester,
  tool: ToolDefinition,
): ToolDefinition {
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
      const { actor } = requester.payload;
      // The link goes to the user whose credentials the Turn acts with.
      const userId = credentialUserSubjectId(credentialContext);
      if (
        userId === undefined ||
        !isUserActor(actor) ||
        !isPersonSource(requester.source) ||
        !(await waitsForSignIn(deps, turn.conversationId))
      ) {
        return failed(
          result,
          missingAuthorizationReason(target.provider, {
            personCredentials: userId !== undefined,
          }),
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
      // Main disables the sign-in for a bot author. Main ends that Turn
      // silently; here the model gets main's text and answers the bot.
      if (requester.payload.authorIsBot) {
        return failed(
          result,
          new AuthorizationFlowDisabledError("plugin", target.provider).message,
        );
      }
      const link = await sendLink(deps, turn, {
        userId,
        actor,
        source: requester.source,
        ...target,
      });
      if (typeof link === "string") {
        return failed(result, link);
      }
      const label = formatProviderLabel(deps.app, target.provider);
      await postAuthPauseNotice(deps, turn, {
        actor,
        providerLabel: label,
        request: requestText([requester]),
      });
      return {
        content: [
          {
            type: "text",
            text: `${label} needs the person to sign in. ${link.reused ? "The private sign-in link that they already have still works" : "The runtime sent them a private sign-in link"}. The Turn waits until they sign in.`,
          },
        ],
        details: result.details,
        waits: {
          reason: pluginWaitReason(target.provider, userId),
          untilMs: link.expiresAtMs,
        },
      };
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

type LinkTarget = {
  userId: string;
  actor: UserActor;
  source: Extract<Source, { kind: "slack" | "web" }>;
  provider: string;
  scope?: string;
};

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
