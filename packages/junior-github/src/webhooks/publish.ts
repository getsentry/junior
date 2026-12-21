import {
  eventInputSchema,
  type EventInput,
  type EventPublisher,
  type PluginLogger,
  type PluginStartedTaskDefinition,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { gitHubPullRequestResource } from "../events/pull-request.js";

export const GITHUB_PUBLISH_EVENTS_TASK = "publishEvents";

const feedbackTargetSchema = z.object({
  commentId: z.number(),
  commentKind: z.enum(["conversation", "review", "review_body"]),
  pullRequest: z.number(),
  repo: z.string().min(1),
});
type FeedbackTarget = z.output<typeof feedbackTargetSchema>;

export interface PublishArgs {
  events: Pick<EventPublisher, "publish">;
  log?: Pick<PluginLogger, "error"> | undefined;
  markFeedbackReviewing(target: FeedbackTarget): Promise<void>;
}

function feedbackTarget(event: EventInput): FeedbackTarget | undefined {
  if (!event.eventType.startsWith("pull_request.")) return undefined;
  const target = feedbackTargetSchema.safeParse(event.data).data;
  return target &&
    event.identifier ===
      gitHubPullRequestResource({
        number: target.pullRequest,
        repo: target.repo,
      }).identifier
    ? target
    : undefined;
}

function withObjectType(event: EventInput): EventInput {
  return {
    ...event,
    objectType: event.eventType.startsWith("pull_request.")
      ? "code_change"
      : event.eventType.startsWith("issue.")
        ? "task"
        : event.eventType.startsWith("deployment.")
          ? "deployment"
          : "item",
  };
}

async function markReviewing(
  args: PublishArgs,
  target: FeedbackTarget,
): Promise<void> {
  try {
    await args.markFeedbackReviewing(target);
  } catch (error) {
    args.log?.error("GitHub pull request feedback reaction failed", {
      commentId: target.commentId,
      errorType: error instanceof Error ? error.name : "UnknownError",
      repository: target.repo,
    });
  }
}

export async function publishGitHubEvents(
  args: PublishArgs,
  events: readonly EventInput[],
  onFailure: (event: EventInput, error: unknown) => void,
): Promise<void> {
  let marked = false;
  /* oxlint-disable no-await-in-loop -- Publish in delivery order, so watchers see events in the order they happened. */
  for (const event of events) {
    try {
      const { startedWork } = await args.events.publish(withObjectType(event));
      const target = startedWork && !marked ? feedbackTarget(event) : undefined;
      if (target) {
        marked = true;
        await markReviewing(args, target);
      }
    } catch (error) {
      onFailure(event, error);
    }
  }
  /* oxlint-enable no-await-in-loop */
}

const payloadSchema = z.object({ events: z.array(eventInputSchema) }).strict();

export function githubPublishEventsTask(
  options: Pick<PublishArgs, "markFeedbackReviewing">,
): PluginStartedTaskDefinition<typeof payloadSchema> {
  return {
    payload: payloadSchema,
    async run(ctx) {
      await publishGitHubEvents(
        { ...ctx, ...options },
        ctx.payload.events,
        (_event, error) => {
          throw error;
        },
      );
    },
  };
}
