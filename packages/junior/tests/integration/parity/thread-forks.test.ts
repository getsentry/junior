// A person asks a Quick question about one of Junior's delivered replies,
// and its hidden fork goes on from that reply, on each engine.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type AgentPrompt, messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

// The web viewer asks a Quick question about the reply with this text.
async function fork(fixture: Fixture, conversationId: string, text: string) {
  const reply = (await fixture.events(conversationId)).find(
    ({ type, payload }) =>
      type === "message" &&
      payload["role"] === "assistant" &&
      payload["text"] === text,
  );
  const response = await fixture.webRequest(
    `/api/threads/${encodeURIComponent(conversationId)}/quick-questions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        messageId: reply!.payload["messageId"],
        quote: text,
      }),
    },
  );
  return ((await response.json()) as { threadId: string }).threadId;
}

// The provider caches a request prefix of tools, system prompt, and
// messages. Pi moves its cache breakpoint on each request, so leave it out.
function cachedPrefix(prompt: AgentPrompt, messageCount: number): string {
  return JSON.stringify(
    {
      tools: prompt.tools,
      system: prompt.system,
      messages: prompt.messages.slice(0, messageCount),
    },
    (key, value: unknown) => (key === "cache_control" ? undefined : value),
  );
}

describe.each(ENGINES)(
  "conversation forks on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("delivery:reader-fork-delivered-reply", () => {
      it("forks at a delivered reply without later Turns, and forks that fork at its reply", async () => {
        const fixture = await createEngineFixture({ engine });
        // Later requests hold earlier texts, so the newest text routes first.
        fixture.model.replyIn("WHAT-NOW", "NESTED-ANSWER");
        fixture.model.replyIn("CHANGE-IT", "CODENAME-BIRCH");
        fixture.model.replyIn("LATER-TURN", "LATER-REPLY");
        fixture.model.reply("CODENAME-MAPLE");
        const sourceId = await fixture.webMessage({ text: "SET-MAPLE" });
        await fixture.drain();
        // The fork is at the first reply, so it does not know this Turn.
        await fixture.webMessage({
          text: "LATER-TURN",
          conversationId: sourceId,
        });
        await fixture.drain();

        const forkId = await fork(fixture, sourceId, "CODENAME-MAPLE");
        await fixture.webMessage({ text: "CHANGE-IT", conversationId: forkId });
        await fixture.drain();
        const nestedId = await fork(fixture, forkId, "CODENAME-BIRCH");
        await fixture.webMessage({
          text: "WHAT-NOW",
          conversationId: nestedId,
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const nested = prompts.find((prompt) =>
          messageTexts(prompt).some((text) => text.includes("WHAT-NOW")),
        );
        const texts = messageTexts(nested!).join("\n");
        for (const text of [
          "SET-MAPLE",
          "CODENAME-MAPLE",
          "CHANGE-IT",
          "CODENAME-BIRCH",
          "This fork is a Quick question",
        ]) {
          expect(texts).toContain(text);
        }
        expect(texts).not.toContain("LATER-REPLY");
        expect(
          (await fixture.events(nestedId)).filter(
            ({ type, payload }) =>
              type === "message" && payload["text"] === "NESTED-ANSWER",
          ),
        ).toHaveLength(1);
      });
    });

    describe("delivery:reader-fork-source-prompt-cache", () => {
      it("sends a Quick question of a Slack thread with its source's cached prefix and session", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("CHANGE-IT", "CODENAME-BIRCH");
        fixture.model.reply("CODENAME-MAPLE");
        await fixture.mention({ text: "SET-MAPLE", ts: "100" });
        await fixture.drain();
        const sourceId = fixture.conversationId("100");
        const [source] = fixture.model.agentPrompts();

        const forkId = await fork(fixture, sourceId, "CODENAME-MAPLE");
        await fixture.webMessage({ text: "CHANGE-IT", conversationId: forkId });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const forkIndex = prompts.findIndex((prompt) =>
          messageTexts(prompt).some((text) => text.includes("CHANGE-IT")),
        );
        expect(forkIndex).toBeGreaterThan(0);
        expect(cachedPrefix(prompts[forkIndex]!, source!.messages.length)).toBe(
          cachedPrefix(source!, source!.messages.length),
        );
        expect(fixture.model.agentSessions()[forkIndex]).toBe(
          fixture.model.agentSessions()[0],
        );
        // It replies on the web, so it updates its Slack system prompt.
        expect(messageTexts(prompts[forkIndex]!).join()).toContain(
          'Removed system prompt section "slack-actions".',
        );
      });
    });
  },
);
