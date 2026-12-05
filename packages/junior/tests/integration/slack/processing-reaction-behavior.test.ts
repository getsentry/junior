import { describe, expect, it, vi } from "vitest";
import type { AgentRun } from "@/chat/agent/types";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import {
  createConversationWorkHarness,
  handleSlackWebhookAndFlush,
  SLACK_BOT_USER_ID,
  slackEnvelope,
  slackWebhookRequest,
} from "../../fixtures/conversation-work";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { finishRun } from "../../fixtures/thread-input";
import { queueSlackApiError } from "../../msw/handlers/slack-api";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

// Integration tests do not run the agent. The runner ends each Turn as the
// agent does.
const agentRunner = { run: (run: AgentRun) => finishRun(testApp(), run) };

/** Send one Slack mention through ingress, then run its queued work. */
async function mentionAndRun(runner: AgentRunner = agentRunner): Promise<void> {
  const work = await createConversationWorkHarness(testApp(), runner);
  const response = await handleSlackWebhookAndFlush({
    request: slackWebhookRequest(
      slackEnvelope({ text: `<@${SLACK_BOT_USER_ID}> inspect the deploy` }),
    ),
    services: {
      app: testApp(),
      getSlackAdapter: () => work.adapter,
      queue: work.queue,
      runtime: work.runtime,
      state: work.state,
    },
  });
  expect(response.status).toBe(200);
  while (work.queue.hasQueuedMessages()) {
    await work.process(work.queue.takeMessage());
  }
}

function reactionNames(calls: ReturnType<typeof slackApiOutbox.calls>) {
  return calls.map((call) => call.params["name"]);
}

/** List each reaction add and remove in the order that Slack got them. */
function reactionActions(): string[] {
  return slackApiOutbox
    .calls()
    .filter(
      (call) =>
        call.method === "reactions.add" || call.method === "reactions.remove",
    )
    .map((call) => `${call.method} ${String(call.params["name"])}`);
}

/** Fail the first agent attempt before it saves its input, then finish. */
function failFirstAttempt(): AgentRunner & { attempts: () => number } {
  let attempts = 0;
  return {
    attempts: () => attempts,
    run: async (run) => {
      attempts += 1;
      // Injected fault: the mailbox delivers the mention again.
      if (attempts === 1) throw new Error("transient agent failure");
      return await finishRun(testApp(), run);
    },
  };
}

describe("Slack processing reaction", () => {
  it("adds the processing reaction once for a mention and replaces it when the Turn ends", async () => {
    await mentionAndRun();

    expect(reactionNames(slackApiOutbox.reactionAdds())).toEqual([
      "eyes",
      "white_check_mark",
    ]);
    expect(reactionNames(slackApiOutbox.reactionRemovals())).toEqual(["eyes"]);
  });

  it("adds the processing reaction in the Turn when ingress could not", async () => {
    // Injected fault: Slack rate limits the ingress reaction.
    queueSlackApiError("reactions.add", {
      error: "ratelimited",
      status: 429,
      headers: { "retry-after": "60" },
    });

    await mentionAndRun();

    expect(reactionNames(slackApiOutbox.reactionAdds())).toEqual([
      "eyes",
      "eyes",
      "white_check_mark",
    ]);
    expect(reactionNames(slackApiOutbox.reactionRemovals())).toEqual(["eyes"]);
  });

  it("adds the processing reaction again when a Turn retries", async () => {
    const runner = failFirstAttempt();
    await mentionAndRun(runner);

    expect(runner.attempts()).toBe(2);
    expect(reactionNames(slackApiOutbox.reactionAdds())).toEqual([
      "eyes",
      "eyes",
      "white_check_mark",
    ]);
    expect(reactionNames(slackApiOutbox.reactionRemovals())).toEqual([
      "eyes",
      "eyes",
    ]);
  });

  it.each(["get", "delete"] as const)(
    "adds the processing reaction again when a Turn retries after a receipt %s failed",
    async (method) => {
      // Injected fault: state fails once when the first attempt takes the
      // receipt, so that attempt adds the reaction itself.
      const state = testApp().state;
      const original = state[method].bind(state);
      let failed = false;
      vi.spyOn(state, method).mockImplementation(async (key: string) => {
        if (!failed && key.startsWith("junior:slack:processing-reaction:")) {
          failed = true;
          throw new Error("state unavailable");
        }
        return await original(key);
      });
      const runner = failFirstAttempt();

      await mentionAndRun(runner);

      expect(runner.attempts()).toBe(2);
      expect(reactionActions()).toEqual([
        "reactions.add eyes",
        "reactions.add eyes",
        "reactions.remove eyes",
        "reactions.add eyes",
        "reactions.remove eyes",
        "reactions.add white_check_mark",
      ]);
    },
  );
});
