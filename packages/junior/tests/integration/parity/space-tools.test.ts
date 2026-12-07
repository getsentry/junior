// listSpaces, moveConversationToSpace, and updateSpace, called by a web
// Turn on each engine.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  OTHER_WEB_VIEWER_EMAIL,
} from "../../fixtures/engine";

/** A catalog tool's call, through executeTool. */
const call = (name: string, args: Record<string, unknown>): AgentStep => ({
  text: "",
  toolCalls: [
    { name: "executeTool", arguments: { tool_name: name, arguments: args } },
  ],
});

function firstResult(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return (
    block && { content: String(block["content"]), isError: block["is_error"] }
  );
}

const ok = (value: unknown) => ({
  content: JSON.stringify(value),
  isError: false,
});

const spaceSchema = z.object({ id: z.string() });

describe.each(ENGINES)("Space tools on %s", { timeout: 60_000 }, (engine) => {
  async function twoSpaces() {
    const fixture = await createEngineFixture({ engine });
    const create = async (body: Record<string, string>) =>
      spaceSchema.parse(
        await (
          await fixture.webRequest("/api/spaces", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          })
        ).json(),
      ).id;
    const alpha = await create({ name: "Alpha" });
    const secret = await create({ name: "Secret", visibility: "private" });
    return { fixture, alpha, secret };
  }

  describe("product-features:space-list-tool", () => {
    it("lists public Spaces with membership, and hides a private one outside it", async () => {
      const { fixture, alpha } = await twoSpaces();
      fixture.model.reply(
        call("listSpaces", {}),
        call("listSpaces", { membership: "member" }),
        "Done.",
        call("listSpaces", {}),
        "Done.",
      );
      await fixture.webMessage({ text: "which spaces?" });
      await fixture.drain();
      await fixture.webMessage({
        text: "which spaces?",
        viewerEmail: OTHER_WEB_VIEWER_EMAIL,
      });
      await fixture.drain();
      const results = fixture.model.agentPrompts().map(firstResult);
      const alphaFor = (member: boolean) => ({
        spaces: [{ id: alpha, name: "Alpha", visibility: "public", member }],
      });

      expect([results[1], results[2], results[4]]).toEqual([
        ok(alphaFor(true)),
        ok(alphaFor(true)),
        ok(alphaFor(false)),
      ]);
    });
  });

  describe("product-features:space-move-conversation-tool", () => {
    it("moves into and out of a public Space, and refuses a private one or a Space the person is not in", async () => {
      const { fixture, alpha, secret } = await twoSpaces();
      fixture.model.reply(
        call("moveConversationToSpace", { space: secret }),
        call("moveConversationToSpace", { space: alpha }),
        call("moveConversationToSpace", { space: null }),
        "Done.",
        call("moveConversationToSpace", { space: alpha }),
        "Done.",
      );
      const mine = await fixture.webMessage({ text: "move this" });
      await fixture.drain();
      await fixture.webMessage({
        text: "move this",
        viewerEmail: OTHER_WEB_VIEWER_EMAIL,
      });
      await fixture.drain();
      const results = fixture.model.agentPrompts().map(firstResult);

      expect(results.slice(1, 4)).toEqual([
        {
          content: "A conversation can't move into a private Space.",
          isError: true,
        },
        ok({ conversation_id: mine, space: { id: alpha, name: "Alpha" } }),
        ok({ conversation_id: mine, space: null }),
      ]);
      expect(results[5]).toEqual({
        content: "Join the Space to add work to it.",
        isError: true,
      });
    });
  });

  describe("product-features:space-update-tool", () => {
    it("renames the Space of its Conversation, and refuses a Conversation in no Space", async () => {
      const { fixture, alpha } = await twoSpaces();
      fixture.model.reply(
        call("updateSpace", { name: "Alpha 2" }),
        call("moveConversationToSpace", { space: alpha }),
        "Done.",
        call("updateSpace", { name: "Alpha 2", instructions: "Be brief." }),
        "Done.",
      );
      const mine = await fixture.webMessage({ text: "rename the space" });
      await fixture.drain();
      await fixture.webMessage({
        text: "rename the space",
        conversationId: mine,
      });
      await fixture.drain();
      const results = fixture.model.agentPrompts().map(firstResult);

      expect([results[1], results[4]]).toEqual([
        {
          content:
            "This conversation is in no Space. No change to the call can fix this.",
          isError: true,
        },
        ok({ id: alpha, name: "Alpha 2", instructions: "Be brief." }),
      ]);
    });
  });
});
