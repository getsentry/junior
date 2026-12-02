import { describe, expect, it } from "vitest";
import {
  createEngineFixture,
  ENGINES,
  slackConversationId,
} from "../fixtures/engine";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const THREAD_TS = "1712345.000100";

describe.each(ENGINES)(
  "The Location of a Slack Turn on %s",
  { timeout: 30_000 },
  (engine) => {
    it("saves the channel's Location and visibility for a public-channel mention", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("The deploy looks fine.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const conversationId = slackConversationId(THREAD_TS);
      await expect(
        testApp().stores.conversations.get({ conversationId }),
      ).resolves.toMatchObject({
        destination: { platform: "slack", channelId: expect.any(String) },
        location: { provider: "slack", threadTs: THREAD_TS },
        visibility: "public",
      });
      // The model reads the message with no leading bot mention.
      const personMessages = (await fixture.events(conversationId)).filter(
        (event) => event.type === "message" && event.payload["role"] === "user",
      );
      expect(personMessages).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ text: "check the deploy" }),
        }),
      ]);
    });
  },
);
