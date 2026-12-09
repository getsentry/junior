import { describe, expect, it, vi } from "vitest";
import { pauseConversationDelivery } from "@/conversations/delivery-pause";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  heldReply,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { getCapturedSlackApiCalls } from "../../msw/handlers/slack-api";

// Main's image and file tools on both engines. Each case writes a real PNG
// into the fixture's Sandbox, a temp directory on this host.

const testApp = useAppContext();

const THREAD_TS = "1712345.000100";
const DOT = "/vercel/sandbox/dot.png";
// A 1x1 PNG.
const DOT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const WRITE_DOT: AgentStep = call("bash", {
  command: `echo ${DOT_PNG} | base64 -d > ${DOT}`,
});

function call(name: string, args: Record<string, unknown>): AgentStep {
  return { text: "", toolCalls: [{ name, arguments: args }] };
}

function catalogCall(name: string, args: Record<string, unknown>): AgentStep {
  return call("executeTool", { tool_name: name, arguments: args });
}

interface ToolResult {
  content: unknown;
  isError: boolean;
}

/** The tool results that the model read, after the step that wrote the PNG. */
function toolResults(prompts: readonly AgentPrompt[]): ToolResult[] {
  return prompts.slice(2).flatMap((prompt) => {
    const content = prompt.messages.at(-1)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) =>
      block["type"] === "tool_result"
        ? [{ content: block["content"], isError: block["is_error"] === true }]
        : [],
    );
  });
}

/** The tools that Guardian reviewed in the Conversation, in order. */
async function reviewedTools(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
): Promise<unknown[]> {
  const events = await fixture.events(fixture.conversationId(THREAD_TS));
  return events
    .filter((event) => event.type === "guardian_action_reviewed")
    .map((event) => event.payload["toolName"]);
}

describe.each(ENGINES)("file tools on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:view-image", () => {
    it("shows a sandbox image to the model", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(WRITE_DOT, call("viewImage", { path: DOT }), "Done.");

      await fixture.mention({ text: "Look at the dot.", ts: THREAD_TS });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts())).toEqual([
        {
          content: [
            { type: "text", text: "(see attached image)" },
            {
              type: "image",
              source: {
                type: "base64",
                media_type: "image/png",
                data: DOT_PNG,
              },
            },
          ],
          isError: false,
        },
      ]);
    });
  });

  describe("tools-guardian:send-files-idempotent", () => {
    it("uploads a file once when a later step of the Turn sends it again", async () => {
      const fixture = await createEngineFixture({ engine });
      const send = call("sendFiles", { files: [{ path: DOT }] });
      fixture.model.reply(WRITE_DOT, send, send, "Done.");

      await fixture.mention({ text: "Send me the dot.", ts: THREAD_TS });
      await fixture.drain();

      const [first, second] = toolResults(fixture.model.agentPrompts()).map(
        (result) => JSON.parse(String(result.content)),
      );
      expect(second).toEqual({ deduplicated: true, ...first });
      const uploads = getCapturedSlackApiCalls().filter(
        (captured) => captured.method === "files.completeUploadExternal",
      );
      expect(uploads).toHaveLength(1);
    });
  });

  describe("tools-guardian:slack-send-files", () => {
    it("uploads a sandbox file into the thread and records its delivery", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        WRITE_DOT,
        call("sendFiles", { files: [{ path: DOT }] }),
        "Done.",
      );

      await fixture.mention({ text: "Send me the dot.", ts: THREAD_TS });
      await fixture.drain();

      const [result] = toolResults(fixture.model.agentPrompts());
      expect(JSON.parse(String(result?.content))).toEqual({
        attachment_refs: [{ id: expect.any(String), filename: "dot.png" }],
      });
      const uploads = getCapturedSlackApiCalls().filter((captured) =>
        captured.method.startsWith("files."),
      );
      expect(uploads.map(({ method, params }) => ({ method, params }))).toEqual(
        [
          {
            method: "files.getUploadURLExternal",
            params: { filename: "dot.png", length: "70" },
          },
          {
            method: "files.completeUploadExternal",
            params: {
              files: [{ id: "F_FILE_TEST", title: "dot.png" }],
              channel_id: "C0TEST",
              thread_ts: fixture.slackTs(THREAD_TS),
            },
          },
        ],
      );
      // The upload posts no empty message of its own.
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done."]);
      const events = await fixture.events(fixture.conversationId(THREAD_TS));
      expect(
        events
          .filter((event) => event.type === "attachments_delivered")
          .map((event) => event.payload["attachments"]),
      ).toEqual([
        [
          {
            id: expect.any(String),
            bytes: 70,
            filename: "dot.png",
            contentType: "image/png",
          },
        ],
      ]);
    });
  });

  describe("tools-guardian:send-files-bad-input", () => {
    it("fails a missing path and an empty file list before any upload", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        WRITE_DOT,
        call("sendFiles", { files: [{ path: "/vercel/sandbox/missing.png" }] }),
        call("sendFiles", { files: [] }),
        "Done.",
      );

      await fixture.mention({ text: "Send me the dot.", ts: THREAD_TS });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts())).toEqual([
        {
          content: "failed to read file: /vercel/sandbox/missing.png",
          isError: true,
        },
        {
          content:
            "Invalid tool arguments: files: Too small: expected array to have >=1 items",
          isError: true,
        },
      ]);
      expect(
        getCapturedSlackApiCalls().filter(({ method }) =>
          method.startsWith("files."),
        ),
      ).toEqual([]);
    });
  });

  describe("delivery:slack-send-files-detached", () => {
    it("keeps the files in a detached Conversation and posts nothing", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("I'll send the dot later.");
      await fixture.mention({ text: "Send me the dot later.", ts: THREAD_TS });
      await fixture.drain();
      const conversationId = fixture.conversationId(THREAD_TS);
      await pauseConversationDelivery(testApp(), conversationId);

      fixture.model.reply(
        WRITE_DOT,
        call("sendFiles", { files: [{ path: DOT }] }),
        "Done.",
      );
      await fixture.timerFires({ conversationId, intent: "Send the dot." });
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();

      const [result] = toolResults(fixture.model.agentPrompts().slice(1));
      expect(JSON.parse(String(result?.content))).toEqual({
        attachment_refs: [{ id: expect.any(String), filename: "dot.png" }],
      });
      expect(
        getCapturedSlackApiCalls().filter((captured) =>
          captured.method.startsWith("files."),
        ),
      ).toEqual([]);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "I'll send the dot later.",
      ]);
    });
  });

  describe("delivery:web-turn-send-files", () => {
    it("keeps a web Turn's files in its Slack Conversation and posts nothing", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Hi.");
      await fixture.mention({ text: "Hello.", ts: THREAD_TS });
      await fixture.drain();
      const conversationId = fixture.conversationId(THREAD_TS);
      await fixture.webJoin(conversationId);

      fixture.model.reply(
        WRITE_DOT,
        call("sendFiles", { files: [{ path: DOT }] }),
        "Done.",
      );
      await fixture.webMessage({ text: "Send me the dot.", conversationId });
      await fixture.drain();

      const [result] = toolResults(fixture.model.agentPrompts().slice(1));
      expect(JSON.parse(String(result?.content))).toEqual({
        attachment_refs: [{ id: expect.any(String), filename: "dot.png" }],
      });
      expect(
        getCapturedSlackApiCalls().filter((captured) =>
          captured.method.startsWith("files."),
        ),
      ).toEqual([]);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Hi."]);
    });
  });

  describe("tools-guardian:web-send-files", () => {
    /** Each file that the web Conversation stored as delivered. */
    async function delivered(
      fixture: Awaited<ReturnType<typeof createEngineFixture>>,
      conversationId: string,
    ): Promise<unknown[]> {
      const events = await fixture.events(conversationId);
      return events
        .filter((event) => event.type === "attachments_delivered")
        .map((event) => event.payload["attachments"]);
    }

    it("attaches a sandbox file to a web Conversation, without Slack or publishing", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        WRITE_DOT,
        call("sendFiles", { files: [{ path: DOT }] }),
        "Done.",
      );

      const conversationId = await fixture.webMessage({
        text: "Send me the dot.",
      });
      await fixture.drain();

      const [result] = toolResults(fixture.model.agentPrompts());
      const refs = JSON.parse(String(result?.content))["attachment_refs"];
      expect(refs).toEqual([{ id: expect.any(String), filename: "dot.png" }]);
      expect(
        getCapturedSlackApiCalls().filter((captured) =>
          captured.method.startsWith("files."),
        ),
      ).toEqual([]);
      expect(await delivered(fixture, conversationId)).toEqual([
        [
          {
            id: refs[0].id,
            bytes: 70,
            filename: "dot.png",
            contentType: "image/png",
          },
        ],
      ]);
      const path = `/api/conversations/${encodeURIComponent(conversationId)}/attachments/${refs[0].id}`;
      const download = await fixture.webRequest(path, {});
      expect(download.status).toBe(200);
      expect(Buffer.from(await download.arrayBuffer()).toString("base64")).toBe(
        DOT_PNG,
      );
      // The file is not public: a request without a viewer cannot read it.
      expect((await fixture.request(path)).status).toBe(404);
    });

    it("reports no delivery when storage fails, and sends the same file on a retry", async () => {
      const fixture = await createEngineFixture({ engine });
      // Storage fails until the model sends the same file again.
      const put = vi
        .spyOn(fixture.attachmentStorage, "put")
        .mockRejectedValue(new Error("Storage unavailable"));
      const send = call("sendFiles", { files: [{ path: DOT }] });
      const retry = heldReply(send);
      fixture.model.reply(WRITE_DOT, send, retry, "Done.");

      const conversationId = await fixture.webMessage({
        text: "Send me the dot.",
      });
      let deliveredBeforeRetry: unknown[] = [];
      void retry.requested.then(async () => {
        deliveredBeforeRetry = await delivered(fixture, conversationId);
        put.mockRestore();
        retry.release();
      });
      await fixture.drain();

      const [failed, retried] = toolResults(fixture.model.agentPrompts());
      expect(failed?.isError).toBe(true);
      expect(deliveredBeforeRetry).toEqual([]);
      // A failed send saves no operation result, on either engine, so the
      // retry stores the file instead of reusing an empty result.
      const refs = JSON.parse(String(retried?.content))["attachment_refs"];
      expect(refs).toEqual([{ id: expect.any(String), filename: "dot.png" }]);
      expect(await delivered(fixture, conversationId)).toEqual([
        [
          {
            id: refs[0].id,
            bytes: 70,
            filename: "dot.png",
            contentType: "image/png",
          },
        ],
      ]);
    });
  });

  describe("tools-guardian:publish-unpublish-image", () => {
    it("publishes a sandbox image, unpublishes only this Conversation's, and reviews both", async () => {
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.com");
      const fixture = await createEngineFixture({ engine });
      // A script, so the unpublish call can pass the URL that publish gave.
      fixture.model.reply(
        WRITE_DOT,
        call("codemode", {
          code: [
            `const published = await tools.publishImage({ path: "${DOT}", expires_in_minutes: 5 });`,
            "const unpublished = await tools.unpublishImage({ ref: published.url });",
            "return { published, unpublished };",
          ].join("\n"),
        }),
        catalogCall("unpublishImage", {
          ref: "00000000-0000-4000-8000-000000000000.png",
        }),
        "Done.",
      );

      await fixture.mention({ text: "Publish the dot.", ts: THREAD_TS });
      await fixture.drain();

      const [script, foreign] = toolResults(fixture.model.agentPrompts());
      const returned: { published: { url: string } } = JSON.parse(
        String(script?.content).split("Return value:\n")[1] ?? "",
      );
      expect(returned).toEqual({
        published: {
          bytes: 70,
          content_type: "image/png",
          expires_at: expect.any(String),
          public: true,
          url: expect.stringMatching(
            /^https:\/\/junior\.example\.com\/public\/artifacts\/[0-9a-f-]{36}\.png$/,
          ),
        },
        unpublished: {
          filename: returned.published.url.split("/").at(-1),
          unpublished: true,
        },
      });
      expect(foreign).toEqual({
        content:
          "artifact not found for this conversation: 00000000-0000-4000-8000-000000000000.png. Pass the URL or filename that publishImage returned in this conversation.",
        isError: true,
      });
      expect(await reviewedTools(fixture)).toEqual([
        "bash",
        "publishImage",
        "unpublishImage",
        "unpublishImage",
      ]);
    });
  });

  describe("tools-guardian:image-generate", () => {
    it("edits a sandbox image and writes the result as a sandbox file", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        WRITE_DOT,
        catalogCall("imageGenerate", {
          prompt: "Make it blue.",
          images: [DOT],
        }),
        "Done.",
      );

      await fixture.mention({ text: "Make the dot blue.", ts: THREAD_TS });
      await fixture.drain();

      const [returned] = toolResults(fixture.model.agentPrompts());
      const result: { images: Array<{ path: string; bytes: number }> } =
        JSON.parse(String(returned?.content));
      expect(result).toEqual({
        model: "openai/gpt-image-2",
        prompt: "Make it blue.",
        enriched_prompt: "Make it blue.",
        image_count: 1,
        images: [
          {
            path: expect.stringMatching(
              /^\/tmp\/jr\/gen\/[0-9a-f]+\/generated-image-\d+-1\.png$/,
            ),
            filename: expect.stringMatching(/^generated-image-\d+-1\.png$/),
            mime_type: "image/png",
            bytes: expect.any(Number),
          },
        ],
        delivery:
          "Generated images were written to sandbox paths. To share them, pass the returned image objects unchanged as sendFiles files.",
      });
      const [image] = result.images;
      expect(
        (await fixture.sandbox.readFile(String(image?.path)))?.byteLength,
      ).toBe(image?.bytes);
    });
  });
});
