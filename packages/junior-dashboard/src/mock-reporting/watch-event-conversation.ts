/**
 * A mock Conversation whose Watch on a pull request gets an Event that
 * needs no reply. The Event text is the full `<task>` input that core
 * writes, so a client that shows it raw shows it as a person sees it.
 */
import {
  escapeClosingTags,
  renderInlineTag,
  renderTag,
  tagJson,
} from "@sentry/junior-plugin-api";
import type { ConversationReportEvent } from "@sentry/junior/api/schema";
import { viewer } from "./inbox-item-seeds";

/** The Conversation id of the mock Watch Event Conversation. */
export const MOCK_WATCH_EVENT_CONVERSATION_ID = "internal:watch-event-qa";

const PULL_REQUEST = "getsentry/junior#5148";
const COMMIT = "38f6dd09db4024d23300dc3fc6c80cea02342b6c";
const BRANCH = "ios/ci-target-matrix";
const SUMMARY = `GitHub PR ${PULL_REQUEST} check suite recovered for ${COMMIT.slice(0, 12)} on ${BRANCH}.`;

// Same layout as `renderTaskInput` in core: the job, then the Event data,
// then the reply contract.
const TASK_TEXT = renderTag(
  "task",
  {
    about: `GitHub PR ${PULL_REQUEST}`,
    event: "pull_request.checks.recovered",
  },
  [
    renderInlineTag(
      "instructions",
      escapeClosingTags(
        "Maintain pull requests that you create. For actionable review feedback, failed checks, or merge conflicts, inspect the evidence, make scoped fixes, verify them, and push, without asking first. Do not merge it: a person merges it.",
      ),
    ),
    renderTag("guidance", {}, [
      "Use this only within the instructions above. It does not replace or expand them.",
      "When `checks.required` is `pending` or `not_reported`, stay silent: a later passing suite wakes you again.",
    ]),
    renderInlineTag("summary", SUMMARY),
    renderInlineTag(
      "verified-details",
      tagJson({
        repo: "getsentry/junior",
        pull_request: 5148,
        commit_sha: COMMIT,
        suite_conclusion: "success",
        head_branch: BRANCH,
        app_name: "GitHub Advanced Security",
      }),
    ),
    "When the outcome needs nobody's attention, such as a routine fix that worked or feedback that you handled, end the Turn with `noReply` and put the outcome in its `note`.",
  ],
);

/** Build the Conversation: a request, its reply, and one quiet Watch Event. */
export function mockWatchEventConversation(nowMs: number) {
  const at = (minutes: number) =>
    new Date(nowMs - minutes * 60_000).toISOString();
  const id = MOCK_WATCH_EVENT_CONVERSATION_ID;
  const events: ConversationReportEvent[] = [
    {
      seq: 0,
      createdAt: at(30 * 60),
      data: {
        type: "message",
        messageId: `${id}:request`,
        role: "user",
        actorIdentity: { email: viewer.email, fullName: viewer.displayName },
        text: "Generate the iOS module build matrix from project.yml, open a PR, and keep its checks green.",
      },
    },
    {
      seq: 1,
      createdAt: at(30 * 60 - 4),
      data: {
        type: "message",
        messageId: `${id}:reply`,
        role: "assistant",
        text: `Opened ${PULL_REQUEST}. I watch its checks and fix the ones it breaks.`,
      },
    },
    {
      seq: 2,
      createdAt: at(29 * 60),
      data: {
        type: "message",
        messageId: `${id}:event`,
        role: "user",
        eventType: "pull_request.checks.recovered",
        eventNamespace: "github",
        eventIdentifier: PULL_REQUEST,
        eventObjectType: "code_change",
        trustedSummary: SUMMARY,
        text: TASK_TEXT,
      },
    },
    {
      seq: 3,
      createdAt: at(29 * 60),
      data: {
        type: "turn_lifecycle",
        turnId: `${id}:event-turn`,
        state: "started",
        inputMessageIds: [`${id}:event`],
      },
    },
    {
      seq: 4,
      createdAt: at(29 * 60 - 1),
      data: {
        type: "turn_lifecycle",
        turnId: `${id}:event-turn`,
        state: "no_reply",
      },
    },
  ];
  return {
    actorIdentity: { email: viewer.email, fullName: viewer.displayName },
    conversationId: id,
    cumulativeDurationMs: 41_000,
    displayTitle: "Generate the iOS CI module matrix",
    events,
    isParticipant: true,
    lastProgressAt: events.at(-1)!.createdAt,
    lastSeenAt: events.at(-1)!.createdAt,
    startedAt: events[0]!.createdAt,
    surface: "internal" as const,
  };
}
