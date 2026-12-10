import sharp from "sharp";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

// How images reach the model on both engines.

const imageBlockSchema = z.object({ source: z.object({ data: z.string() }) });

/** The width and height of each image that the model read, in order. */
async function imageSizes(prompt: AgentPrompt): Promise<number[][]> {
  const images = prompt.messages.flatMap((message) =>
    Array.isArray(message.content)
      ? message.content.filter((block) => block["type"] === "image")
      : [],
  );
  return await Promise.all(
    images.map(async (block) => {
      const { source } = imageBlockSchema.parse(block);
      const { width, height } = await sharp(
        Buffer.from(source.data, "base64"),
      ).metadata();
      return [width, height];
    }),
  );
}

describe.each(ENGINES)("model images on %s", { timeout: 60_000 }, (engine) => {
  describe("model-prompt:image-context-fit", () => {
    it("scales an image over the model's limits down before the request", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("A wide image.");
      const wide = await sharp({
        create: {
          width: 4000,
          height: 100,
          channels: 3,
          background: { r: 255, g: 0, b: 0 },
        },
      })
        .png()
        .toBuffer();

      await fixture.webMessage({
        text: "What is in this image?",
        files: [{ filename: "wide.png", contentType: "image/png", body: wide }],
      });
      await fixture.drain();

      expect(await imageSizes(fixture.model.agentPrompts()[0]!)).toEqual([
        [2576, 64],
      ]);
    });
  });
});
