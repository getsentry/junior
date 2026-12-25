import type {
  Destination,
  ReplyAttribution,
  Source,
  SystemActor,
  TaskOutcome,
} from "@sentry/junior-plugin-api";
import type { CredentialContext } from "@/chat/credentials/context";
import type { Actor } from "@/chat/actor";
import type { SlackActionToken } from "@/chat/slack-format/action-token";

export type AgentInstructionActor = {
  authorId?: string;
  authorName?: string;
  /*
   * TODO(dcramer): Use a provider-neutral message id after prompt attributes no
   * longer require the Slack timestamp.
   */
  slackTs?: string;
};

export type AgentDispatch = {
  actor?: SystemActor;
  id: string;
  metadata?: Record<string, string> | undefined;
  plugin?: string;
  replyAttribution?: ReplyAttribution | undefined;
  outcomes?: TaskOutcome[] | undefined;
  skill?: string;
  declaresResult?: boolean;
};

export type AgentRun = {
  threadId: string;
  turnId: string;

  actor?: Actor;
  credentialContext?: CredentialContext | undefined;
  source: Source;
  /*
   * TODO(dcramer): Remove AgentRun.destination after tool side effects use
   * feature-owned targets and place context comes from Location.
   */
  destination: Destination;
  dispatch?: AgentDispatch | undefined;

  /*
   * TODO(dcramer): Move ephemeral Slack credentials into provider-owned
   * tool/prompt context so the shared run edge stays neutral.
   */
  slackActionToken?: SlackActionToken | undefined;
  toolChannelId?: string | undefined;
};

export function actorFromRun(
  run: Pick<AgentRun, "actor" | "dispatch" | "credentialContext">,
): Actor | undefined {
  if (run.dispatch?.actor) {
    return run.dispatch.actor;
  }
  if (run.actor) {
    return run.actor;
  }
  if (run.credentialContext && !("type" in run.credentialContext.actor)) {
    return run.credentialContext.actor;
  }
  return undefined;
}

export function toolInvocationDestination(
  run: Pick<AgentRun, "destination" | "toolChannelId">,
): Destination {
  if (run.destination.platform !== "slack" || !run.toolChannelId) {
    return run.destination;
  }
  return {
    platform: "slack",
    teamId: run.destination.teamId,
    channelId: run.toolChannelId,
  };
}
