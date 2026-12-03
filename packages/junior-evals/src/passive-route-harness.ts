/**
 * Isolated harness for the passive reply router of subscribed threads. It
 * builds the router input with the runtime's own text and context functions,
 * then calls the real `createSubscribedReplyPolicy` with the configured
 * decision model. It does not run the agent, Slack ingress, or Postgres.
 */
import type { AppContext } from "@/app/context";
import { createJuniorRuntimeServices } from "@/chat/app/services";
import { mapBounded } from "@/chat/fan-out";
import { stripLeadingBotMention } from "@/chat/runtime/thread-context";
import type { TurnMessageText } from "@/chat/runtime/turn-input";
import {
  ROUTER_CONFIDENCE_THRESHOLD,
  type SubscribedDecisionInput,
} from "@/chat/services/subscribed-decision";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import { buildConversationContext } from "@/chat/slack/thread-context";
import type {
  ConversationMessage,
  ThreadConversationState,
} from "@/chat/state/conversation";
import {
  attachHarnessRunToError,
  createHarness,
  normalizeHarnessRun,
  type DescribeEvalOptions,
  type HarnessResultLike,
  type JsonValue,
} from "vitest-evals";

/** The assistant's Slack user id in eval threads. Opaque, like a real one. */
export const ASSISTANT_SLACK_ID = "U07KQ2M9ZPA";
/** The assistant's name in eval threads. Suites pin the bot name to it. */
export const ASSISTANT_NAME = "junior";

/** A person who posts in the eval thread, with an opaque Slack user id. */
export interface ThreadPerson {
  id: string;
  name: string;
}

/** One thread message. A message with no `author` is the assistant's. */
export interface ThreadLine {
  author?: ThreadPerson;
  /** The message @mentions the assistant, so the assistant replied to it. */
  mention?: boolean;
  text: string;
}

/** A thread message from a person. */
interface PersonLine extends ThreadLine {
  /** The message has a file attached. */
  attachments?: boolean;
  author: ThreadPerson;
}

/** One passive routing case: the thread so far and its latest message. */
export interface PassiveRouteEvalInput {
  expected: "reply" | "quiet";
  latest: PersonLine;
  /** The label is unsettled: record the result, but do not fail on it. */
  reportOnly?: boolean;
  thread: ThreadLine[];
}

interface PassiveRouteEvalOutput extends Record<string, JsonValue> {
  decisions: string[];
  expected: string;
  /** Smallest distance of a reply probability from the threshold. */
  minMargin: number | null;
  passed: boolean;
  replies: number;
  replyProbabilities: Array<number | null>;
  reportOnly: boolean;
}

// The model decides each case this many times, live. A quiet case must stay
// quiet in every run; a reply case must reply in most runs.
const RUNS = 5;
const MODEL_ROUTE_REASON_RE = /:(?:reply|stay_quiet|unsubscribe) p=\d/;
const UNSUBSCRIBE_ROUTE_RE = /:unsubscribe p=/;

/** The text that the Slack runtime keeps for a message, as in `runtime.ts`. */
function turnText(
  line: ThreadLine,
  bot: { userId: string; userName: string },
): TurnMessageText {
  return {
    rawText: line.text,
    userText: stripLeadingBotMention(stripLeadingSteeringOverride(line.text), {
      botUserId: bot.userId,
      botUserName: bot.userName,
      stripLeadingSlackMentionToken: Boolean(line.mention),
    }),
  };
}

function toMessage(
  line: ThreadLine,
  index: number,
  bot: { userId: string; userName: string },
  meta: ConversationMessage["meta"],
): ConversationMessage {
  const base = {
    id: `m${index}`,
    text: turnText(line, bot).userText,
    createdAtMs: Date.UTC(2026, 0, 5, 17, index),
    seq: index + 1,
  };
  if (!line.author) {
    return { ...base, role: "assistant", meta: { source: "slack" } };
  }
  return {
    ...base,
    role: "user",
    author: {
      userId: line.author.id,
      fullName: line.author.name,
      isBot: false,
    },
    meta: { source: "slack", ...meta },
  };
}

/**
 * Build the router input that the Slack runtime builds for this thread. The
 * runtime marks each earlier passive message that it did not answer.
 */
function buildPassiveRouteInput(
  input: PassiveRouteEvalInput,
  bot: { userId: string; userName: string },
): SubscribedDecisionInput {
  const messages = [
    ...input.thread.map((line, index) =>
      toMessage(
        line,
        index,
        bot,
        line.mention
          ? { explicitMention: true, replied: true }
          : { replied: false },
      ),
    ),
    toMessage(input.latest, input.thread.length, bot, {}),
  ];
  const conversation: ThreadConversationState = {
    schemaVersion: 1,
    messages,
    processing: {},
    vision: { byFileId: {} },
  };
  const text = turnText(input.latest, bot);
  return {
    rawText: text.rawText,
    text: text.userText,
    conversationContext: buildConversationContext(conversation, {
      assistantName: bot.userName,
      excludeMessageIds: [`m${messages.length - 1}`],
    }).text,
    author: {
      name: input.latest.author.name,
      isBot: false,
    },
    hasAttachments: Boolean(input.latest.attachments),
    isExplicitMention: false,
    context: { conversationId: "slack:CEVAL:1712345.0001" },
  };
}

/** vitest-evals harness: repeated live routing decisions per case. */
function passiveRouteHarness(testApp: () => AppContext) {
  return createHarness<PassiveRouteEvalInput, PassiveRouteEvalOutput>({
    name: "passive-route",
    run: async ({ input }) => {
      const app = testApp();
      const { bot } = app.config;
      const routerInput = buildPassiveRouteInput(input, {
        userId: ASSISTANT_SLACK_ID,
        userName: bot.userName,
      });
      const policy = createJuniorRuntimeServices(app).subscribedReplyPolicy;
      const results = await mapBounded(Array.from({ length: RUNS }), () =>
        policy(routerInput),
      );
      const replyProbabilities = results.map(
        (result) => result.replyProbability ?? null,
      );
      const replies = results.filter((result) => result.shouldReply).length;
      const decisions = results.map((result) => result.reason);
      // Only a decision model route carries a probability in its reason.
      if (!decisions.every((reason) => MODEL_ROUTE_REASON_RE.test(reason))) {
        throw new Error(
          `A fixed rule decided before the model. Decisions: ${decisions.join(", ")}`,
        );
      }
      const margins = replyProbabilities.flatMap((p) =>
        p === null ? [] : [Math.abs(p - ROUTER_CONFIDENCE_THRESHOLD)],
      );
      const minMargin = margins.length > 0 ? Math.min(...margins) : null;
      // No case tells the assistant to leave, so even a low-confidence
      // unsubscribe choice is wrong.
      const unsubscribes = results.filter(
        (result) =>
          result.shouldUnsubscribe || UNSUBSCRIBE_ROUTE_RE.test(result.reason),
      ).length;
      const passed =
        unsubscribes === 0 &&
        (input.expected === "quiet" ? replies === 0 : replies * 2 > RUNS);
      const summary = `Replied ${replies}/${RUNS}, unsubscribed ${unsubscribes}/${RUNS}; expected ${input.expected}. Reply p: ${replyProbabilities.map((p) => p?.toFixed(2) ?? "none").join(", ")}. Decisions: ${decisions.join(", ")}`;
      const result: HarnessResultLike<PassiveRouteEvalOutput> = {
        output: {
          expected: input.expected,
          passed,
          reportOnly: Boolean(input.reportOnly),
          replies,
          replyProbabilities,
          minMargin,
          decisions,
        },
        events: [
          { type: "message", role: "user", content: input.latest.text },
          {
            type: "message",
            role: "assistant",
            content: `${input.reportOnly ? `Report only, ${passed ? "passed" : "failed"}. ` : ""}${summary}`,
          },
        ],
        usage: { provider: "vercel-ai-gateway", model: bot.decisionModelId },
      };
      if (!passed && !input.reportOnly) {
        // Attach the run so a failing case still writes its margins.
        throw attachHarnessRunToError(
          new Error(summary),
          normalizeHarnessRun(input, result),
        );
      }
      return result;
    },
  });
}

/** Shared vitest-evals suite options for passive route evals. */
export function createPassiveRouteEvals(testApp: () => AppContext) {
  return {
    harness: passiveRouteHarness(testApp),
    judges: [],
    judgeThreshold: null,
  } satisfies DescribeEvalOptions<
    PassiveRouteEvalInput,
    PassiveRouteEvalOutput,
    ReturnType<typeof passiveRouteHarness>
  >;
}
