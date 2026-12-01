/**
 * Isolated harness for the passive reply router of subscribed threads.
 *
 * Builds the thread context with the real `buildConversationContext`, then
 * calls the real `createSubscribedReplyPolicy` with the configured decision
 * model. It does not run the agent, Slack ingress, or Postgres.
 */
import { getAppContext } from "@/app/context";
import { completeDecision } from "@/chat/core-model";
import { mapBounded } from "@/chat/fan-out";
import { createSubscribedReplyPolicy } from "@/chat/services/subscribed-reply-policy";
import { buildConversationContext } from "@/chat/slack/thread-context";
import type {
  ConversationMessage,
  ThreadConversationState,
} from "@/chat/state/conversation";
import {
  createHarness,
  type DescribeEvalOptions,
  type JsonValue,
} from "vitest-evals";

/** A person or another bot that posts in the eval thread. */
export interface ThreadPerson {
  id: string;
  isBot?: boolean;
  name: string;
}

/** One thread message. A message with no `author` is the assistant's. */
export interface ThreadLine {
  author?: ThreadPerson;
  /** The message @mentions the assistant, so the assistant replied to it. */
  mention?: boolean;
  text: string;
}

/** One passive routing case: the thread so far and its latest message. */
export interface PassiveRouteEvalInput {
  expected: "reply" | "quiet";
  /** A fixed stay-quiet rule, such as preflight, may decide the case. */
  fixedRuleMayStayQuiet?: boolean;
  latest: ThreadLine & {
    /** The message has a file attached. */
    attachments?: boolean;
    author: ThreadPerson;
  };
  thread: ThreadLine[];
}

interface PassiveRouteEvalOutput extends Record<string, JsonValue> {
  decisions: string[];
  expected: string;
  replies: number;
}

// The model decides each case this many times. A quiet case must stay quiet
// in every run; a reply case must reply in most runs.
// Every run must reach the model unless the case allows a fixed quiet rule.
const RUNS = 3;
const MODEL_ROUTE_REASON_RE = /:(?:reply|stay_quiet|unsubscribe) p=\d/;
const UNSUBSCRIBE_ROUTE_RE = /:unsubscribe p=/;
const ASSISTANT_NAME = "junior";

function toMessage(line: ThreadLine, index: number): ConversationMessage {
  const base = {
    id: `m${index}`,
    text: line.text,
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
      isBot: line.author.isBot ?? false,
    },
    // The runtime records each passive message that it did not answer.
    meta: line.mention
      ? { source: "slack", explicitMention: true, replied: true }
      : { source: "slack", replied: false, skippedReason: "side_conversation" },
  };
}

/** vitest-evals harness: repeated routing decisions per case, exact bar. */
export const passiveRouteHarness = createHarness<
  PassiveRouteEvalInput,
  PassiveRouteEvalOutput
>({
  name: "passive-route",
  run: async ({ input }) => {
    // Cases call the assistant "junior", so pin the configured bot name.
    const bot = { ...getAppContext().config.bot, userName: ASSISTANT_NAME };
    const lines = [...input.thread, input.latest];
    const conversation: ThreadConversationState = {
      schemaVersion: 1,
      messages: lines.map(toMessage),
      processing: {},
      vision: { byFileId: {} },
    };
    const conversationContext = buildConversationContext(conversation, {
      assistantName: bot.userName,
      excludeMessageIds: [`m${lines.length - 1}`],
    }).text;
    const policy = createSubscribedReplyPolicy({ bot, completeDecision });
    const results = await mapBounded(Array.from({ length: RUNS }), () =>
      policy({
        rawText: input.latest.text,
        text: input.latest.text,
        conversationContext,
        author: {
          name: input.latest.author.name,
          isBot: input.latest.author.isBot ?? false,
        },
        hasAttachments: Boolean(input.latest.attachments),
        isExplicitMention: false,
        context: { conversationId: "slack:CEVAL:1712345.0001" },
      }),
    );
    const replies = results.filter((result) => result.shouldReply).length;
    // The reason holds the route probability, which is only a diagnostic.
    const decisions = results.map((result) => result.reason);
    // Only a decision model route carries a probability in its reason.
    if (
      !input.fixedRuleMayStayQuiet &&
      !decisions.every((reason) => MODEL_ROUTE_REASON_RE.test(reason))
    ) {
      throw new Error(
        `A fixed rule decided before the model. Decisions: ${decisions.join(", ")}`,
      );
    }
    // No case tells the assistant to leave, so even a low-confidence
    // unsubscribe choice is wrong.
    const unsubscribes = results.filter(
      (result) =>
        result.shouldUnsubscribe || UNSUBSCRIBE_ROUTE_RE.test(result.reason),
    ).length;
    if (unsubscribes > 0) {
      throw new Error(
        `Router chose unsubscribe ${unsubscribes}/${RUNS} times. Decisions: ${decisions.join(", ")}`,
      );
    }
    const passed =
      input.expected === "quiet" ? replies === 0 : replies * 2 > RUNS;
    if (!passed) {
      throw new Error(
        `Router replied ${replies}/${RUNS} times; expected ${input.expected}. Decisions: ${decisions.join(", ")}`,
      );
    }
    return {
      output: { expected: input.expected, replies, decisions },
      events: [
        { type: "message", role: "user", content: input.latest.text },
        {
          type: "message",
          role: "assistant",
          content: `Replied ${replies}/${RUNS}: ${decisions.join(", ")}`,
        },
      ],
      usage: { provider: "vercel-ai-gateway", model: bot.decisionModelId },
    };
  },
});

/** Shared vitest-evals suite options for passive route evals. */
export const passiveRouteEvals = {
  harness: passiveRouteHarness,
  judges: [],
  judgeThreshold: null,
} satisfies DescribeEvalOptions<
  PassiveRouteEvalInput,
  PassiveRouteEvalOutput,
  typeof passiveRouteHarness
>;
