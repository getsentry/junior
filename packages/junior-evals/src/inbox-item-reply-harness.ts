/**
 * Isolated harness for the decision that matches a thread reply to the open
 * Inbox items it answers.
 *
 * Calls the real `matchReplyToInboxItems` with the configured decision
 * model. It does not run the agent, Slack ingress, Postgres, or Redis.
 */
import { getAppContext } from "@/app/context";
import {
  createHarness,
  type DescribeEvalOptions,
  type JsonValue,
} from "vitest-evals";
import {
  matchReplyToInboxItems,
  type ReplyMatchItem,
} from "@/chat/inbox-items/reply-match";

interface InboxItemReplyEvalInput {
  /** Ids of the items that the reply answers. */
  expected: string[];
  /** Open items in the thread, in the order the agent added them. */
  items: ReplyMatchItem[];
  reply: string;
}

interface InboxItemReplyEvalOutput extends Record<string, JsonValue> {
  expected: string[];
  matched: string[];
}

/** Lightweight vitest-evals harness for exact reply match cases. */
export const inboxItemReplyHarness = createHarness<
  InboxItemReplyEvalInput,
  InboxItemReplyEvalOutput
>({
  name: "inbox-item-reply",
  run: async ({ input }) => {
    const ids = await matchReplyToInboxItems(getAppContext(), {
      conversationId: "slack:CEVAL:1712345.0001",
      items: input.items,
      text: input.reply,
    });
    const order = (values: Iterable<string>) => [...values].sort();
    const matched = order(ids);
    const expected = order(input.expected);
    if (JSON.stringify(matched) !== JSON.stringify(expected)) {
      throw new Error(
        `Reply matched [${matched.join(", ")}]; expected [${expected.join(", ")}]`,
      );
    }
    return {
      output: { expected, matched },
      events: [
        {
          type: "message",
          role: "user",
          content: input.reply,
        },
        {
          type: "message",
          role: "assistant",
          content: `Answers: ${matched.join(", ") || "none"}`,
        },
      ],
      usage: {
        provider: "vercel-ai-gateway",
        model: getAppContext().config.bot.decisionModelId,
      },
    };
  },
});

/** Shared vitest-evals suite options for exact reply match evals. */
export const inboxItemReplyEvals = {
  harness: inboxItemReplyHarness,
  judges: [],
  judgeThreshold: null,
} satisfies DescribeEvalOptions<
  InboxItemReplyEvalInput,
  InboxItemReplyEvalOutput,
  typeof inboxItemReplyHarness
>;
