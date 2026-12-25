import { describe, expect, it } from "vitest";
import { createEngineFixture } from "../fixtures/engine";

const THREAD_TS = "1712345.000100";

const RUN_BUILT = [
  "viewImage",
  "imageGenerate",
  "sendFiles",
  "createPreview",
  "addReaction",
  "slackCanvasCreate",
];

describe("Tool exposure", { timeout: 60_000 }, () => {
  describe("tools-guardian:run-built-tools-by-capability", () => {
    it("lists the run-built tools that a Slack channel and a web Conversation can use", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("Slack.", "Web.");
      await fixture.mention({ text: "hi", ts: THREAD_TS });
      await fixture.drain();
      await fixture.webMessage({ text: "hi" });
      await fixture.drain();
      const [slack, web] = fixture.model
        .agentPrompts()
        .map(({ tools }) =>
          tools
            .map(({ name }) => name)
            .filter((name) => RUN_BUILT.includes(name)),
        );

      expect({ slack, web }).toEqual({
        slack: ["viewImage", "sendFiles"],
        web: ["viewImage", "sendFiles"],
      });
    });
  });
});
