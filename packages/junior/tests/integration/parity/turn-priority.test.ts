// Which waiting input runs first: an interrupt, such as a dashboard
// message, runs before older deferred input, such as an MCP message.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { heldReply, messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_ORIGIN,
  MCP_TEST_VIEWER,
} from "../../fixtures/mcp-http";

const accepted = z.object({ conversationId: z.string() });

describe.each(ENGINES)("Turn priority on %s", { timeout: 60_000 }, (engine) => {
  describe("turn-lifecycle:interrupts-before-deferred", () => {
    it("runs a dashboard message before an older deferred MCP message", async () => {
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
      fixture.model.reply(step, "FIRST-DONE", "DEFERRED-DONE");
      const created = await call("createConversation", {
        idempotencyKey: "first",
        message: "MCP-FIRST",
      });
      const { conversationId } = accepted.parse(created.structuredContent);
      await step.requested;
      // An MCP message is deferred by default, and waits first.
      await call("sendMessage", { conversationId, message: "MCP-DEFERRED" });
      await fixture.webMessage({
        conversationId,
        viewerEmail: MCP_TEST_VIEWER,
        text: "WEB-INTERRUPT",
      });
      step.release();
      await fixture.drain();

      // Per model request: whether it has the deferred and the interrupt.
      const prompts = fixture.model.agentPrompts().map((prompt) => {
        const texts = messageTexts(prompt).join("\n");
        return [
          texts.includes("MCP-DEFERRED"),
          texts.includes("WEB-INTERRUPT"),
        ];
      });
      expect(prompts).toEqual([
        [false, false],
        [false, true],
        [true, true],
      ]);
      const events = await fixture.events(conversationId);
      expect(
        events.filter((event) => event.type === "turn_started"),
      ).toHaveLength(2);
      expect(
        events
          .filter(
            (event) =>
              event.type === "message" && event.payload["role"] === "assistant",
          )
          .map((event) => event.payload["text"]),
      ).toEqual(["FIRST-DONE", "DEFERRED-DONE"]);
    });

    it("runs a dashboard message before an older deferred MCP message when no Turn runs", async () => {
      const fixture = await createEngineFixture({
        allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
        dashboardUrl: MCP_TEST_ORIGIN,
        engine,
      });
      const call = await fixture.mcpClient(MCP_TEST_VIEWER);
      fixture.model.reply("FIRST-DONE", "INTERRUPT-DONE", "DEFERRED-DONE");
      const created = await call("createConversation", {
        idempotencyKey: "first",
        message: "MCP-FIRST",
      });
      const { conversationId } = accepted.parse(created.structuredContent);
      await fixture.drain();
      // Both wait with no Turn running: the deferred MCP message first.
      await fixture.together(async () => {
        await call("sendMessage", { conversationId, message: "MCP-DEFERRED" });
        await fixture.webMessage({
          conversationId,
          viewerEmail: MCP_TEST_VIEWER,
          text: "WEB-INTERRUPT",
        });
      });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts().map((prompt) => {
        const texts = messageTexts(prompt).join("\n");
        return [
          texts.includes("MCP-DEFERRED"),
          texts.includes("WEB-INTERRUPT"),
        ];
      });
      expect(prompts).toEqual([
        [false, false],
        [false, true],
        [true, true],
      ]);
      const events = await fixture.events(conversationId);
      expect(
        events
          .filter(
            (event) =>
              event.type === "message" && event.payload["role"] === "assistant",
          )
          .map((event) => event.payload["text"]),
      ).toEqual(["FIRST-DONE", "INTERRUPT-DONE", "DEFERRED-DONE"]);
    });
  });
});
