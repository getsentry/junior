import type { AppContext } from "@/app/context";
import { createJuniorRuntimeServices } from "@/chat/app/services";
import { mapBounded } from "@/fan-out";
import { stripLeadingBotMention } from "@/chat/runtime/slack-message";
import type { TurnMessageText } from "@/chat/runtime/turn-input";
import {
  ROUTER_CONFIDENCE_THRESHOLD,
  type SubscribedDecisionInput,
} from "@/chat/services/subscribed-decision";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import { buildThreadContext } from "@/chat/slack/thread-context";
import type { ThreadMessage, ThreadState } from "@/chat/state/thread";
import {
  attachHarnessRunToError,
  createHarness,
  normalizeHarnessRun,
  type DescribeEvalOptions,
  type HarnessResultLike,
  type JsonValue,
} from "vitest-evals";

export const ASSISTANT_SLACK_ID = "U07KQ2M9ZPA";
export const ASSISTANT_NAME = "junior";

export interface ThreadPerson {
  id: string;
  name: string;
}

export interface ThreadLine {
  author?: ThreadPerson;
  mention?: boolean;
  text: string;
}

interface PersonLine extends ThreadLine {
  attachments?: boolean;
  author: ThreadPerson;
}

export interface PassiveRouteEvalInput {
  expected: "reply" | "quiet";
  latest: PersonLine;
  reportOnly?: boolean;
  thread: ThreadLine[];
}

interface PassiveRouteEvalOutput extends Record<string, JsonValue> {
  decisions: string[];
  expected: string;
  minMargin: number | null;
  passed: boolean;
  replies: number;
  replyProbabilities: Array<number | null>;
  reportOnly: boolean;
}

const RUNS = 5;
const MODEL_ROUTE_REASON_RE = /:(?:reply|stay_quiet|unsubscribe) p=\d/;
const UNSUBSCRIBE_ROUTE_RE = /:unsubscribe p=/;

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
  meta: ThreadMessage["meta"],
): ThreadMessage {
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
  const thread: ThreadState = {
    schemaVersion: 1,
    messages,
    processing: {},
    vision: { byFileId: {} },
  };
  const text = turnText(input.latest, bot);
  return {
    rawText: text.rawText,
    text: text.userText,
    conversationContext: buildThreadContext(thread, {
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

function passiveRouteHarness(testApp: () => AppContext) {
  return createHarness<PassiveRouteEvalInput, PassiveRouteEvalOutput>({
    name: "passive-route",
    run: async ({ input }) => {
      const app = testApp();
      const { bot } = app.config;
      const routerInput = buildPassiveRouteInput(input, {
        userId: ASSISTANT_SLACK_ID,
        userName: bot.name,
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
      if (!decisions.every((reason) => MODEL_ROUTE_REASON_RE.test(reason))) {
        throw new Error(
          `A fixed rule decided before the model. Decisions: ${decisions.join(", ")}`,
        );
      }
      const margins = replyProbabilities.flatMap((p) =>
        p === null ? [] : [Math.abs(p - ROUTER_CONFIDENCE_THRESHOLD)],
      );
      const minMargin = margins.length > 0 ? Math.min(...margins) : null;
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
        throw attachHarnessRunToError(
          new Error(summary),
          normalizeHarnessRun(input, result),
        );
      }
      return result;
    },
  });
}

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
