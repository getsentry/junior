import type { TaskOutcomeInput } from "./task-outcomes-schema";
import type { SlackDestination, TaskOutcome } from "@sentry/junior-plugin-api";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";

export async function resolveTaskOutcomes(
  app: SlackWorkspaceContext,
  outcomes: TaskOutcomeInput[] | undefined,
  currentDestination: SlackDestination,
  creatorSlackUserId: string,
): Promise<TaskOutcome[]> {
  if (outcomes === undefined) {
    return [];
  }
  const directMessageChannelId = outcomes.some(
    (outcome) => outcome.destination !== "current_conversation",
  )
    ? await app.slackWorkspace.openDirectMessage(creatorSlackUserId)
    : undefined;
  const resolved: TaskOutcome[] = [];
  for (const outcome of outcomes) {
    if (outcome.destination === "current_conversation") {
      resolved.push({
        action: "send_message",
        destination: currentDestination,
      });
      continue;
    }
    if (!directMessageChannelId) continue;
    resolved.push({
      action: "send_message",
      destination: {
        platform: "slack",
        teamId: currentDestination.teamId,
        channelId: directMessageChannelId,
      },
    });
  }
  return resolved;
}

function outcomeTargetsDestination(
  outcome: TaskOutcome,
  destination: SlackDestination,
): boolean {
  return (
    outcome.destination.teamId === destination.teamId &&
    outcome.destination.channelId === destination.channelId &&
    (!outcome.destination.threadTs ||
      outcome.destination.threadTs === destination.threadTs)
  );
}

export function effectiveTaskOutcomes(
  outcomes: TaskOutcome[],
  destination: SlackDestination,
): TaskOutcome[] {
  return outcomes.map((outcome) =>
    destination.threadTs && outcomeTargetsDestination(outcome, destination)
      ? {
          ...outcome,
          destination,
        }
      : outcome,
  );
}

export function moveTaskOutcomes(
  outcomes: TaskOutcome[],
  currentDestination: SlackDestination,
  nextDestination: SlackDestination,
): TaskOutcome[] {
  return effectiveTaskOutcomes(outcomes, currentDestination).map((outcome) =>
    outcomeTargetsDestination(outcome, currentDestination)
      ? { ...outcome, destination: nextDestination }
      : outcome,
  );
}
