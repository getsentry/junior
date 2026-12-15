import {
  destinationSchema,
  type Destination,
  type SlackDestination,
} from "@sentry/junior-plugin-api";
import {
  parseSlackChannelReferenceId,
  parseSlackTeamId,
} from "@/chat/slack/ids";

export function createSlackDestination(input: {
  channelId: string | undefined;
  teamId: string | undefined;
}): Destination | undefined {
  const channelId = parseSlackChannelReferenceId(input.channelId);
  const teamId = parseSlackTeamId(input.teamId);
  if (!channelId || !teamId) {
    return undefined;
  }
  return { platform: "slack", teamId, channelId };
}

export function parseDestination(value: unknown): Destination | undefined {
  const parsed = destinationSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function requireSlackDestination(
  destination: Destination | undefined,
  action: string,
): SlackDestination {
  if (destination?.platform === "slack") {
    return destination;
  }
  throw new Error(`${action} requires a Slack destination`);
}

export function sameDestination(
  left: Destination,
  right: Destination,
): boolean {
  if (left.platform !== right.platform) {
    return false;
  }
  if (left.platform === "local" && right.platform === "local") {
    return left.conversationId === right.conversationId;
  }
  if (left.platform === "slack" && right.platform === "slack") {
    return left.teamId === right.teamId && left.channelId === right.channelId;
  }
  return false;
}

export function destinationKey(destination: Destination): string {
  if (destination.platform === "local") {
    return destination.conversationId;
  }
  return `slack:${destination.teamId}:${destination.channelId}`;
}
