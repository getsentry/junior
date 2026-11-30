import { getAppContext } from "@/app/context";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentRun } from "@/chat/agent/types";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import { closeDb } from "@/chat/db";
import { disconnectStateAdapter } from "@/chat/state/adapter";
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

// Integration tests do not run the agent. The runner ends each Turn as the
// agent does.
const agentRunner = { run: (run: AgentRun) => finishRun(run) };

/** Send one Slack mention through ingress, then run its queued work. */
async function mentionAndRun(runner: AgentRunner = agentRunner): Promise<void> {
  const work = await createConversationWorkHarness(runner);
  const response = await handleSlackWebhookAndFlush({
    request: slackWebhookRequest(
      slackEnvelope({ text: `<@${SLACK_BOT_USER_ID}> inspect the deploy` }),
    ),
    services: {
      app: getAppContext(),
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

describe("Slack processing reaction", () => {
  afterEach(async () => {
    await disconnectStateAdapter();
    await closeDb();
  });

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
    let attempts = 0;
    await mentionAndRun({
      run: async (run) => {
        attempts += 1;
        // Injected fault: the first attempt fails before it saves its input,
        // so the mailbox delivers the mention again.
        if (attempts === 1) throw new Error("transient agent failure");
        return await finishRun(run);
      },
    });

    expect(attempts).toBe(2);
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
});
