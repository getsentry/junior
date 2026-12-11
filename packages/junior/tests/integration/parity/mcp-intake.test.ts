// An MCP client's messages, on each engine: a new Conversation and its
// retry, a follow-up that waits for the running Turn or joins it, another
// person's Conversation, and a steer of a queued message.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { steerThreadPendingMessagesResponseSchema } from "@/api/schema";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  OTHER_WEB_VIEWER_EMAIL,
  type Engine,
} from "../../fixtures/engine";
import {
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_ORIGIN,
  MCP_TEST_VIEWER,
} from "../../fixtures/mcp-http";

const accepted = z.object({
  threadId: z.string(),
  cursor: z.string(),
  messageId: z.string(),
});

/** A Conversation that an MCP client started, whose first Turn waits. */
async function runningThread(engine: Engine) {
  const fixture = await createEngineFixture({
    allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    dashboardUrl: MCP_TEST_ORIGIN,
    engine,
  });
  const call = await fixture.mcpClient(MCP_TEST_VIEWER);
  const step = heldReply({
    text: "",
    toolCalls: [{ name: "systemTime", arguments: {} }],
  });
  fixture.model.reply(step, "FIRST-DONE", "NEXT-DONE");
  const created = await call("createThread", {
    idempotencyKey: "first",
    message: "MCP-FIRST",
  });
  await step.requested;
  return {
    call,
    created,
    threadId: accepted.parse(created.structuredContent).threadId,
    fixture,
    release: step.release,
  };
}

/** The person messages that each agent model request holds. */
function promptsWith(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  text: string,
) {
  return fixture.model
    .agentPrompts()
    .map((prompt) => messageTexts(prompt).some((each) => each.includes(text)));
}

describe.each(ENGINES)("MCP intake on %s", { timeout: 60_000 }, (engine) => {
  describe("intake:mcp-create-conversation", () => {
    it("starts a Conversation with the message and dedupes a retry", async () => {
      const { call, created, threadId, fixture, release } =
        await runningThread(engine);
      const retried = await call("createThread", {
        idempotencyKey: "first",
        message: "MCP-FIRST",
      });
      release();
      await fixture.drain();
      const read = await call("getThread", { threadId });

      const pendingMessages = [
        {
          author: MCP_TEST_VIEWER,
          createdAt: expect.any(String),
          delivery: "defer",
          messageId: accepted.parse(created.structuredContent).messageId,
          text: "MCP-FIRST",
        },
      ];
      expect(created.structuredContent).toEqual({
        threadId,
        cursor: expect.any(String),
        messageId: expect.any(String),
        pendingMessages,
        status: "accepted",
        url: expect.stringContaining("/conversations/"),
      });
      // The running Turn already read the message, so none waits.
      expect(retried.structuredContent).toEqual({
        ...(created.structuredContent as object),
        pendingMessages: [],
        status: "duplicate",
      });
      expect(promptsWith(fixture, "MCP-FIRST")).toEqual([true, true]);
      expect(read.structuredContent).toMatchObject({
        thread: { status: "done", surface: "api", turnActive: false },
        lastReply: { role: "assistant", text: "FIRST-DONE" },
        pendingMessages: [],
      });
    });
  });

  describe("intake:mcp-send-message", () => {
    it("reports another person's Conversation as not found", async () => {
      const { threadId, fixture, release } = await runningThread(engine);
      const other = await fixture.mcpClient(OTHER_WEB_VIEWER_EMAIL);
      const sent = await other("sendMessage", {
        threadId,
        message: "MCP-STRANGER",
      });
      release();
      await fixture.drain();

      expect(sent).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Thread not found." }],
      });
      expect(promptsWith(fixture, "MCP-STRANGER")).toEqual([false, false]);
    });

    describe("turn-lifecycle:mcp-send-defer-default", () => {
      it("waits for the running Turn by default", async () => {
        const { call, threadId, fixture, release } =
          await runningThread(engine);
        const sent = await call("sendMessage", {
          threadId,
          message: "MCP-DEFER",
        });
        release();
        await fixture.drain();

        expect(sent.structuredContent).toMatchObject({
          pendingMessages: [{ delivery: "defer", text: "MCP-DEFER" }],
          status: "accepted",
        });
        // The running Turn ends first, and the next Turn takes the message.
        expect(promptsWith(fixture, "MCP-DEFER")).toEqual([false, false, true]);
      });

      it("joins the running Turn at its next step with delivery interrupt", async () => {
        const { call, threadId, fixture, release } =
          await runningThread(engine);
        const sent = await call("sendMessage", {
          threadId,
          delivery: "interrupt",
          message: "MCP-JOIN",
        });
        release();
        await fixture.drain();

        expect(sent.structuredContent).toMatchObject({
          pendingMessages: [{ delivery: "interrupt", text: "MCP-JOIN" }],
        });
        expect(promptsWith(fixture, "MCP-JOIN")).toEqual([false, true]);
      });
    });
  });

  describe("turn-lifecycle:steer-queued", () => {
    it("lets only the author steer a queued message into the running Turn", async () => {
      const { call, threadId, fixture, release } =
        await runningThread(engine);
      const { messageId } = accepted.parse(
        (
          await call("sendMessage", {
            threadId,
            message: "MCP-STEERED",
          })
        ).structuredContent,
      );
      const steer = (viewerEmail: string) =>
        fixture.webRequest(
          `/api/threads/${encodeURIComponent(threadId)}/queued-messages/steer`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ inboundMessageIds: [messageId] }),
          },
          viewerEmail,
        );

      await expect(steer(OTHER_WEB_VIEWER_EMAIL)).rejects.toThrow(/403/);
      const steered = steerThreadPendingMessagesResponseSchema.parse(
        await (await steer(MCP_TEST_VIEWER)).json(),
      );
      release();
      await fixture.drain();

      expect(steered.steeredInboundMessageIds).toEqual([messageId]);
      expect(promptsWith(fixture, "MCP-STEERED")).toEqual([false, true]);
    });
  });
});
