import { describe, expect, it, vi } from "vitest";
import { pauseThreadDelivery } from "@/threads/delivery-pause";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  heldReply,
  type AgentPrompt,
  type AgentStep,
} from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";
import { getCapturedSlackApiCalls } from "../msw/handlers/slack-api";
import { OMITTED_HTML_PAGE } from "@/chat/html-pages/model-context";

const testApp = useAppContext();

const THREAD_TS = "1712345.000100";
const DOT = "/vercel/sandbox/dot.png";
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

function toolResults(
  prompts: readonly AgentPrompt[],
  firstCallStep = 2,
): ToolResult[] {
  return prompts.slice(firstCallStep).flatMap((prompt) => {
    const content = prompt.messages.at(-1)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) =>
      block["type"] === "tool_result"
        ? [{ content: block["content"], isError: block["is_error"] === true }]
        : [],
    );
  });
}

async function reviewedTools(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
): Promise<unknown[]> {
  const events = await fixture.events(fixture.threadId(THREAD_TS));
  return events
    .filter((event) => event.type === "guardian_action_reviewed")
    .map((event) => event.payload["toolName"]);
}

describe("file tools", { timeout: 60_000 }, () => {
  describe("tools-guardian:view-image", () => {
    it("shows a sandbox image to the model", async () => {
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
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
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done."]);
      const events = await fixture.events(fixture.threadId(THREAD_TS));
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
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
      fixture.model.reply("I'll send the dot later.");
      await fixture.mention({ text: "Send me the dot later.", ts: THREAD_TS });
      await fixture.drain();
      const threadId = fixture.threadId(THREAD_TS);
      await pauseThreadDelivery(testApp(), threadId);

      fixture.model.reply(
        WRITE_DOT,
        call("sendFiles", { files: [{ path: DOT }] }),
        "Done.",
      );
      await fixture.timerFires({
        threadId,
        intent: "Send the dot.",
      });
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
      const fixture = await createEngineFixture();
      fixture.model.reply("Hi.");
      await fixture.mention({ text: "Hello.", ts: THREAD_TS });
      await fixture.drain();
      const threadId = fixture.threadId(THREAD_TS);
      await fixture.webJoin(threadId);

      fixture.model.reply(
        WRITE_DOT,
        call("sendFiles", { files: [{ path: DOT }] }),
        "Done.",
      );
      await fixture.webMessage({
        text: "Send me the dot.",
        threadId,
      });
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
    async function delivered(
      fixture: Awaited<ReturnType<typeof createEngineFixture>>,
      threadId: string,
    ): Promise<unknown[]> {
      const events = await fixture.events(threadId);
      return events
        .filter((event) => event.type === "attachments_delivered")
        .map((event) => event.payload["attachments"]);
    }

    it("attaches a sandbox file to a web Conversation, without Slack or publishing", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply(
        WRITE_DOT,
        call("sendFiles", { files: [{ path: DOT }] }),
        "Done.",
      );

      const threadId = await fixture.webMessage({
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
      expect(await delivered(fixture, threadId)).toEqual([
        [
          {
            id: refs[0].id,
            bytes: 70,
            filename: "dot.png",
            contentType: "image/png",
          },
        ],
      ]);
      const path = `/api/threads/${encodeURIComponent(threadId)}/attachments/${refs[0].id}`;
      const download = await fixture.webRequest(path, {});
      expect(download.status).toBe(200);
      expect(Buffer.from(await download.arrayBuffer()).toString("base64")).toBe(
        DOT_PNG,
      );
      expect((await fixture.request(path)).status).toBe(404);
    });

    it("reports no delivery when storage fails, and sends the same file on a retry", async () => {
      const fixture = await createEngineFixture();
      const put = vi
        .spyOn(fixture.attachmentStorage, "put")
        .mockRejectedValue(new Error("Storage unavailable"));
      const send = call("sendFiles", { files: [{ path: DOT }] });
      const retry = heldReply(send);
      fixture.model.reply(WRITE_DOT, send, retry, "Done.");

      const threadId = await fixture.webMessage({
        text: "Send me the dot.",
      });
      let deliveredBeforeRetry: unknown[] = [];
      void retry.requested.then(async () => {
        deliveredBeforeRetry = await delivered(fixture, threadId);
        put.mockRestore();
        retry.release();
      });
      await fixture.drain();

      const [failed, retried] = toolResults(fixture.model.agentPrompts());
      expect(failed?.isError).toBe(true);
      expect(deliveredBeforeRetry).toEqual([]);
      const refs = JSON.parse(String(retried?.content))["attachment_refs"];
      expect(refs).toEqual([{ id: expect.any(String), filename: "dot.png" }]);
      expect(await delivered(fixture, threadId)).toEqual([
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

  describe("tools-guardian:show-html-page", () => {
    const PAGE =
      "<!doctype html><title>Empty state options</title><h1>No automations yet</h1>";

    function pageInputs(prompt: AgentPrompt | undefined): unknown[] {
      return (prompt?.messages ?? []).flatMap((message) =>
        Array.isArray(message.content)
          ? message.content.flatMap((block) =>
              block["type"] === "tool_use" && block["name"] === "executeTool"
                ? [block["input"]]
                : [],
            )
          : [],
      );
    }

    it("uploads the page to Slack when there is no dashboard, and keeps a placeholder in later Turns", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply(
        catalogCall("showHtmlPage", {
          title: "Empty state options",
          html: PAGE,
        }),
        "Here are the options.",
      );

      await fixture.mention({ text: "Show me the options.", ts: THREAD_TS });
      await fixture.drain();

      const [result] = toolResults(fixture.model.agentPrompts(), 1);
      expect(JSON.parse(String(result?.content))).toEqual({
        attachment_refs: [
          { id: expect.any(String), filename: "empty-state-options.html" },
        ],
      });
      expect(
        getCapturedSlackApiCalls()
          .filter(({ method }) => method === "files.getUploadURLExternal")
          .map(({ params }) => params["filename"]),
      ).toEqual(["empty-state-options.html"]);
      const events = await fixture.events(fixture.threadId(THREAD_TS));
      expect(
        events
          .filter((event) => event.type === "attachments_delivered")
          .map((event) => event.payload["attachments"]),
      ).toEqual([
        [
          {
            id: expect.any(String),
            bytes: Buffer.byteLength(PAGE),
            filename: "empty-state-options.html",
            contentType: "text/html",
          },
        ],
      ]);
      expect(pageInputs(fixture.model.agentPrompts().at(-1))).toEqual([
        {
          tool_name: "showHtmlPage",
          arguments: { title: "Empty state options", html: PAGE },
        },
      ]);

      fixture.model.reply("Option B.");
      await fixture.mention({
        text: "Which one do you like?",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(pageInputs(fixture.model.agentPrompts().at(-1))).toEqual([
        {
          tool_name: "showHtmlPage",
          arguments: { title: "Empty state options", html: OMITTED_HTML_PAGE },
        },
      ]);
    });

    it("links the reply to the page in the dashboard instead of uploading it", async () => {
      const fixture = await createEngineFixture({
        dashboardUrl: "https://junior.example.test",
      });
      fixture.model.reply(
        catalogCall("showHtmlPage", {
          title: "Empty state options",
          html: PAGE,
        }),
        "Here are the options.",
      );

      await fixture.mention({ text: "Show me the options.", ts: THREAD_TS });
      await fixture.drain();

      const threadId = fixture.threadId(THREAD_TS);
      expect(
        getCapturedSlackApiCalls().filter(({ method }) =>
          method.startsWith("files."),
        ),
      ).toEqual([]);
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        `Here are the options.\n\nWeb page\n<https://junior.example.test/conversations/${encodeURIComponent(threadId)}|Empty state options>\njunior.example.test`,
      ]);
      const events = await fixture.events(threadId);
      expect(
        events
          .filter((event) => event.type === "attachments_delivered")
          .map((event) => event.payload["attachments"]),
      ).toEqual([
        [
          {
            id: expect.any(String),
            bytes: Buffer.byteLength(PAGE),
            filename: "empty-state-options.html",
            contentType: "text/html",
          },
        ],
      ]);
    });

    it("fails a page over 2 MB before any upload", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply(
        call("codemode", {
          code: [
            'const html = `<p>${"x".repeat(2 * 1024 * 1024)}</p>`;',
            'return await tools.showHtmlPage({ title: "Data", html }).catch((error) => error.message);',
          ].join("\n"),
        }),
        "Done.",
      );

      await fixture.mention({ text: "Show me the data.", ts: THREAD_TS });
      await fixture.drain();

      const [script] = toolResults(fixture.model.agentPrompts(), 1);
      expect(String(script?.content)).toContain(
        "The page is 2097159 bytes, over the 2 MB limit. Make it smaller, for example with less inline data, and call again.",
      );
      expect(
        getCapturedSlackApiCalls().filter(({ method }) =>
          method.startsWith("files."),
        ),
      ).toEqual([]);
    });
  });

  describe("tools-guardian:publish-unpublish-image", () => {
    it("publishes a sandbox image, unpublishes only this Conversation's, and reviews both", async () => {
      vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.com");
      const fixture = await createEngineFixture();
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
            /^https:\/\/junior\.example\.com\/public\/files\/[0-9a-f-]{36}\.png$/,
          ),
        },
        unpublished: {
          filename: returned.published.url.split("/").at(-1),
          unpublished: true,
        },
      });
      expect(foreign).toEqual({
        content:
          "image not found for this conversation: 00000000-0000-4000-8000-000000000000.png. Pass the URL or filename that publishImage returned in this conversation.",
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
      const fixture = await createEngineFixture();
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
