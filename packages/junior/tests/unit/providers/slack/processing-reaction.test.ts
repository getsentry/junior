import { describe, expect, it, onTestFinished } from "vitest";

import { startProcessingReactionForMessage } from "@/chat/providers/slack/processing-reaction";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import { useAppContext } from "../../../fixtures/app-context";
import { useLogRecords } from "../../../fixtures/logging";
import { useSentryCapture } from "../../../fixtures/sentry";
import { slackApiOutbox } from "../../../fixtures/slack-api-outbox";
import {
  queueSlackApiError,
  queueSlackApiResponse,
} from "../../../msw/handlers/slack-api";

const records = useLogRecords();
const sentry = useSentryCapture();

const testApp = useAppContext({
  options: {
    slack: {
      processingReactionEmoji: "eyes",
      completedReactionEmoji: "white_check_mark",
    },
  },
});

function slackTs(value: string) {
  const ts = parseSlackMessageTs(value);
  if (!ts) {
    throw new Error(`Invalid test Slack message timestamp: ${value}`);
  }
  return ts;
}

// The reactions that reached Slack, in order.
function reactionCalls() {
  return slackApiOutbox
    .calls()
    .filter(
      (call) =>
        call.method === "reactions.add" || call.method === "reactions.remove",
    )
    .map((call) => ({
      method: call.method,
      channel: call.params["channel"],
      name: call.params["name"],
    }));
}

describe("Slack processing reaction", () => {
  it("removes the processing reaction and adds done on complete", async () => {
    const reaction = await startProcessingReactionForMessage(testApp(), {
      channelId: "C0PROCESSING",
      timestamp: slackTs("1700007301.000000"),
    });

    await reaction.complete();

    expect(reactionCalls()).toEqual([
      { method: "reactions.add", channel: "C0PROCESSING", name: "eyes" },
      { method: "reactions.remove", channel: "C0PROCESSING", name: "eyes" },
      {
        method: "reactions.add",
        channel: "C0PROCESSING",
        name: "white_check_mark",
      },
    ]);
  });

  it("still adds done when removing the processing reaction fails", async () => {
    queueSlackApiError("reactions.remove", { error: "no_reaction" });

    const reaction = await startProcessingReactionForMessage(testApp(), {
      channelId: "C0PROCESSING",
      timestamp: slackTs("1700007302.000000"),
    });

    await reaction.complete();

    expect(slackApiOutbox.reactionRemovals()).toHaveLength(1);
    expect(reactionCalls().at(-1)).toEqual({
      method: "reactions.add",
      channel: "C0PROCESSING",
      name: "white_check_mark",
    });
  });

  it("keeps the processing reaction when keep() is called", async () => {
    const reaction = await startProcessingReactionForMessage(testApp(), {
      channelId: "C0PROCESSING",
      timestamp: slackTs("1700007303.000000"),
    });

    reaction.keep();
    await reaction.complete();

    expect(reactionCalls()).toEqual([
      { method: "reactions.add", channel: "C0PROCESSING", name: "eyes" },
    ]);
  });

  it("logs a deleted message or ack timeout as a warning and captures other failures", async () => {
    queueSlackApiError("reactions.add", { error: "message_not_found" });
    // Slack answers after the 1 second ack deadline.
    let releaseSlowReaction = () => {};
    queueSlackApiResponse("reactions.add", {
      body: { ok: true },
      waitFor: new Promise<void>((resolve) => {
        releaseSlowReaction = resolve;
      }),
    });
    queueSlackApiError("reactions.add", { error: "invalid_auth" });
    onTestFinished(() => releaseSlowReaction());

    for (const ts of [
      "1700007304.000000",
      "1700007305.000000",
      "1700007306.000000",
    ]) {
      await startProcessingReactionForMessage(testApp(), {
        channelId: "C0PROCESSING",
        timestamp: slackTs(ts),
        timeoutMs: 1_000,
      });
    }

    expect(
      records
        .filter(
          (record) =>
            record.eventName === "slack.processing.reaction_add.failed",
        )
        .map((record) => record.level),
    ).toEqual(["warn", "warn", "error"]);
    expect(sentry.events).toHaveLength(1);
    expect(sentry.events[0]?.exception?.values?.[0]?.value).toContain(
      "invalid_auth",
    );
  });
});
