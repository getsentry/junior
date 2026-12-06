// webFetch on each engine: a page comes back as readable text, an image is
// saved in the Sandbox with guidance to share it with sendFiles, and an
// image over the byte limit fails.
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { MAX_FETCH_BYTES } from "@/chat/tool-support/web/constants";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
// A public address, so the fetch needs no DNS lookup.
const ORIGIN = "http://203.0.113.10";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An image body of `bytes` bytes, sent in chunks that a reader can stop. */
function imageStream(bytes: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      const size = Math.min(64 * 1024, bytes - sent);
      if (size <= 0) {
        controller.close();
        return;
      }
      sent += size;
      controller.enqueue(new Uint8Array(size));
    },
  });
}

const fetchUrl = (path: string) => ({
  text: "",
  toolCalls: [{ name: "webFetch", arguments: { url: `${ORIGIN}${path}` } }],
});

describe.each(ENGINES)("webFetch on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:web-fetch-content", () => {
    it("reads a page as text, saves an image for sendFiles, and fails an image over the limit", async () => {
      mswServer.use(
        http.get(
          `${ORIGIN}/status.html`,
          () =>
            new HttpResponse(
              "<html><head><title>Deploy status</title></head><body><script>ignored()</script><h1>Deploys</h1><p>The deploy finished at noon.</p></body></html>",
              { headers: { "content-type": "text/html; charset=utf-8" } },
            ),
        ),
        http.get(
          `${ORIGIN}/chart.png`,
          () =>
            new HttpResponse(PNG, { headers: { "content-type": "image/png" } }),
        ),
        http.get(
          `${ORIGIN}/huge.png`,
          () =>
            new HttpResponse(imageStream(MAX_FETCH_BYTES + 1), {
              headers: { "content-type": "image/png" },
            }),
        ),
      );
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        fetchUrl("/status.html"),
        fetchUrl("/chart.png"),
        fetchUrl("/huge.png"),
        "Done.",
      );

      await fixture.mention({ text: "Read the status page.", ts: THREAD_TS });
      await fixture.drain();

      const [page, image, huge] = fixture.model
        .agentPrompts()
        .slice(1)
        .map((prompt) => String(toolResults(prompt)[0]));
      const pageResult = JSON.parse(page!) as Record<string, unknown>;
      expect(pageResult).toMatchObject({
        url: `${ORIGIN}/status.html`,
        title: "Deploy status",
        content_type: "text/html; charset=utf-8",
        truncated: false,
      });
      expect(pageResult["content"]).toContain("The deploy finished at noon.");
      expect(pageResult["content"]).not.toContain("<p>");
      expect(pageResult["content"]).not.toContain("ignored()");

      const imageResult = JSON.parse(image!) as {
        bytes: number;
        delivery: string;
        images: Array<{ path: string }>;
      };
      expect(imageResult).toMatchObject({
        url: `${ORIGIN}/chart.png`,
        media_type: "image/png",
        bytes: PNG.byteLength,
        delivery:
          "Fetched images were written to sandbox paths. To share them, pass the returned image objects unchanged as sendFiles files.",
      });
      expect(imageResult.images).toEqual([
        expect.objectContaining({ path: expect.stringContaining("chart.png") }),
      ]);
      expect(
        await fixture.sandbox.readFile(imageResult.images[0]!.path),
      ).toEqual(Buffer.from(PNG));

      expect(huge).toBe(
        "image response body too large. Use a smaller image or another URL.",
      );
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done."]);
    });
  });
});
