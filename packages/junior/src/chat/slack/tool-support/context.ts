import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { SlackSource } from "@sentry/junior-plugin-api";
import type { SlackActor } from "@/chat/actor";
import {
  parseSlackChannelReferenceId,
  parseSlackTeamId,
  type SlackChannelId,
  type SlackTeamId,
} from "@/chat/slack/ids";
import {
  parseSlackMessageTs,
  type SlackMessageTs,
} from "@/chat/slack/timestamp";

/**
 * Where a Turn's Slack write tools post: its Destination's channel, its
 * Location's thread, and its Slack message.
 */
export interface SlackPostTarget {
  destinationChannelId: SlackChannelId;
  locationChannelId: SlackChannelId;
  messageChannelId?: SlackChannelId | undefined;
  messageTs?: SlackMessageTs | undefined;
  threadTs?: SlackMessageTs | undefined;
  /**
   * Set when this Turn answers only in the Conversation, such as a web
   * message in a Slack Conversation. Its tools stay listed, so the tool list
   * stays the same, but they post nothing to Slack.
   */
  answersInConversation?: true | undefined;
}

export interface SlackToolContext {
  actor?: SlackActor | undefined;
  /** Channels that scope what the Slack read tools may read. */
  destinationChannelId: SlackChannelId;
  locationChannelId: SlackChannelId;
  teamId: SlackTeamId;
  /**
   * Only a Turn that posts to its Location has it. A child keeps its root's
   * Location for the read tools, but posts nothing there.
   */
  post?: SlackPostTarget | undefined;
}

/** Resolve Slack tool context from the Conversation Location. */
export function getSlackToolContext(
  context: ToolRuntimeContext,
): SlackToolContext | undefined {
  // TODO(dcramer): Remove the Slack Source fallback after every deployed
  // Conversation that came from Slack has a stored Location.
  const source: SlackSource | undefined =
    context.source.kind === "slack" ? context.source : undefined;
  const location =
    context.location?.provider === "slack"
      ? context.location
      : source
        ? {
            provider: "slack" as const,
            teamId: source.teamId,
            channelId: source.channelId,
            threadTs: source.threadTs,
          }
        : undefined;
  if (!location) return undefined;

  const destinationChannelId = parseSlackChannelReferenceId(
    context.destination.platform === "slack"
      ? context.destination.channelId
      : location.channelId,
  );
  const locationChannelId = parseSlackChannelReferenceId(location.channelId);
  const teamId = parseSlackTeamId(location.teamId);
  if (!destinationChannelId || !locationChannelId || !teamId) {
    return undefined;
  }

  // The listed tools pick it, so each Conversation keeps one tool list.
  const { postsToLocation } = context.listedTools ?? context.turnTools;
  return {
    actor: context.actor?.platform === "slack" ? context.actor : undefined,
    destinationChannelId,
    locationChannelId,
    teamId,
    ...(postsToLocation
      ? {
          post: {
            destinationChannelId,
            locationChannelId,
            messageChannelId: source
              ? parseSlackChannelReferenceId(source.channelId)
              : undefined,
            messageTs: parseSlackMessageTs(source?.messageTs),
            threadTs: parseSlackMessageTs(location.threadTs),
            ...(context.turnTools.postsToLocation
              ? undefined
              : { answersInConversation: true as const }),
          },
        }
      : undefined),
  };
}
