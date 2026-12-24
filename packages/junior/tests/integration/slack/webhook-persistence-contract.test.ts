import { describe, expect, it } from "vitest";
import { readSlackTeamDomains } from "@/chat/identities/slack-team-domain";
import {
  SLACK_BOT_USER_ID,
  createSlackAdapterFixture,
  handleSlackWebhookAndFlush,
  slackEnvelope,
  slackWebhookRequest,
} from "../../fixtures/thread-work";
import { failFirstTurnInboxInsert } from "../../fixtures/turn-inbox-fault";
import { useAppContext } from "../../fixtures/app-context";
import { useAcceptingQueue } from "../../fixtures/accepting-queue";
import { turnInputs } from "../../fixtures/turn-inputs";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

describe("Slack webhook persistence contract", () => {
  it.each([
    {
      label: "app mention",
      envelope: slackEnvelope({
        text: `<@${SLACK_BOT_USER_ID}> deploy status`,
      }),
    },
    {
      label: "direct message",
      envelope: slackEnvelope({
        channel: "D123",
        eventType: "message",
        text: "deploy status",
      }),
    },
  ])(
    "returns retryable response when $label persistence fails",
    async (args) => {
      await failFirstTurnInboxInsert(testApp().sql);
      const state = testApp().state;
      await state.connect();
      const slackAdapter = createSlackAdapterFixture();
      const services = {
        app: testApp(),
        getSlackAdapter: () => slackAdapter,
        state,
      };

      const failed = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(args.envelope),
        services,
      });
      expect(failed.status).toBe(503);
      expect(await turnInputs(testApp())).toEqual([]);

      const redelivered = await handleSlackWebhookAndFlush({
        request: slackWebhookRequest(args.envelope),
        services,
      });
      expect(redelivered.status).toBe(200);
      expect(await turnInputs(testApp())).toHaveLength(1);
      expect(await readSlackTeamDomains(testApp(), ["T123"])).toEqual(
        new Map([["T123", "example"]]),
      );
    },
  );
});
