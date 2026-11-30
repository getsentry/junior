import type { AppContext } from "@/app/context-types";
import {
  createSlackActor,
  createSlackResumeActor,
  type Actor,
  type SlackActor,
} from "@/chat/actor";
import type { AgentRun } from "@/chat/agent/types";
import {
  credentialContextForActor,
  type CredentialContext,
} from "@/chat/credentials/context";
import {
  isEventConversationMessage,
  EVENT_SYSTEM_ACTOR,
} from "@/chat/events/actor";
import { getConversationWorkState } from "@/chat/task-execution/store";

/**
 * Best-effort Slack user actor for resume. Never throws (issue #727). It
 * prefers work-state profile data and falls back to the bare author id and
 * destination team when enrichment is missing or unusable.
 */
async function resolveSlackResumeUserActor(
  app: Pick<AppContext, "state">,
  args: {
    conversationId: string;
    teamId: string;
    userId: string;
  },
): Promise<SlackActor | undefined> {
  try {
    const work = await getConversationWorkState({
      state: app.state,
      conversationId: args.conversationId,
    });
    const workActor = work?.actor;
    if (
      workActor?.teamId === args.teamId &&
      workActor.slackUserId === args.userId
    ) {
      try {
        return createSlackActor(args.teamId, args.userId, {
          email: workActor.email,
          fullName: workActor.fullName,
          userName: workActor.slackUserName,
        });
      } catch {
        // Stored profile data is optional enrichment only.
      }
    }
  } catch {
    // Work-state is optional enrichment only.
  }

  try {
    return createSlackResumeActor({
      teamId: args.teamId,
      userId: args.userId,
    });
  } catch {
    return undefined;
  }
}

/**
 * Resolve the Actor and credentials for a resumed Turn: the Actor saved on
 * the Turn, then dispatch data, then legacy Event or Slack Message data.
 * TODO(dcramer): Remove the routing and Message Actor fallbacks after no
 * deployed Turn cursor can omit Actor.
 */
export async function resolveResumeExecutionIdentity(
  app: Pick<AppContext, "state">,
  args: {
    actor?: Actor | undefined;
    conversationId: string;
    routingContext?:
      | Pick<AgentRun, "actor" | "credentialContext" | "dispatch" | "surface">
      | undefined;
    teamId: string;
    userMessage: {
      author?: { userId?: string };
      meta?: { eventType?: string };
    };
  },
): Promise<{ actor: Actor; credentialContext: CredentialContext } | undefined> {
  const routing = args.routingContext;

  // Dispatch supplies its Actor, credentials, and any credential subject.
  if (routing?.credentialContext) {
    const actor =
      args.actor ??
      routing.dispatch?.actor ??
      routing.actor ??
      (!("type" in routing.credentialContext.actor)
        ? routing.credentialContext.actor
        : undefined);
    return actor
      ? { actor, credentialContext: routing.credentialContext }
      : undefined;
  }

  let actor: Actor | undefined = args.actor ?? routing?.actor;
  if (!actor && isEventConversationMessage(args.userMessage)) {
    actor = EVENT_SYSTEM_ACTOR;
  }
  if (!actor && args.userMessage.author?.userId) {
    actor = await resolveSlackResumeUserActor(app, {
      conversationId: args.conversationId,
      teamId: args.teamId,
      userId: args.userMessage.author.userId,
    });
  }
  if (!actor) {
    return undefined;
  }
  return {
    actor,
    credentialContext: credentialContextForActor(actor),
  };
}
