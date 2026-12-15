// listSpaces, updateThread, updateSpace, createSpace, and removeSpace,
// called by a web Turn on each engine.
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
        call("updateThread", { space: secret }),
        call("updateThread", { space: alpha }),
        call("updateThread", { space: null }),
        "Done.",
        call("updateThread", { space: alpha }),
        "Done.",
      );
      await fixture.webMessage({ text: "move this" });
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
        ok({ space: { id: alpha, name: "Alpha" } }),
        ok({ space: null }),
      ]);
      expect(results[5]).toEqual({
        content: "Join the Space to add work to it.",
        isError: true,
      });
    });
  });

  describe("product-features:space-update-tool", () => {
    it("renames the Space that its Conversation is in now, and refuses a Conversation in no Space", async () => {
      const { fixture, alpha } = await twoSpaces();
      fixture.model.reply(
        call("updateSpace", { name: "Alpha 2" }),
        call("updateThread", { space: alpha }),
        // The Space comes from the move earlier in this Turn.
        call("updateSpace", { name: "Alpha 2", instructions: "Be brief." }),
        "Done.",
      );
      await fixture.webMessage({ text: "rename the space" });
      await fixture.drain();
      const results = fixture.model.agentPrompts().map(firstResult);

      expect([results[1], results[3]]).toEqual([
        {
          content:
            "This conversation is in no Space. No change to the call can fix this.",
          isError: true,
        },
        ok({ id: alpha, name: "Alpha 2", instructions: "Be brief." }),
      ]);
    });
  });

  describe("product-features:space-make-remove-tools", () => {
    it("makes its Conversation a Space and turns the Space back", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        call("removeSpace", {}),
        call("createSpace", { name: "Ledger" }),
        call("removeSpace", {}),
        "Done.",
      );
      const threadId = await fixture.webMessage({ text: "make this a space" });
      await fixture.drain();
      const results = fixture.model.agentPrompts().map(firstResult);

      expect(results[1]).toEqual({
        content:
          "This conversation is in no Space. No change to the call can fix this.",
        isError: true,
      });
      expect(JSON.parse(results[2]!.content)).toMatchObject({
        name: "Ledger",
        instructions: null,
      });
      expect(results[3]).toEqual(ok({ thread_id: threadId }));
    });
  });
});
