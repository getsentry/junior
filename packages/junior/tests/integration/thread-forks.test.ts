import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { juniorThreadEvents } from "@/db/schema";
import { type AgentPrompt, messageTexts } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { useAppContext } from "../fixtures/app-context";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const testApp = useAppContext();

async function fork(fixture: Fixture, threadId: string, text: string) {
  const reply = (await fixture.events(threadId)).find(
    ({ type, payload }) =>
      type === "message" &&
      payload["role"] === "assistant" &&
      payload["text"] === text,
  );
  const response = await fixture.webRequest(
    `/api/threads/${encodeURIComponent(threadId)}/quick-questions`,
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

describe("conversation forks", { timeout: 120_000 }, () => {
  describe("delivery:reader-fork-delivered-reply", () => {
    it("forks at a delivered reply without later Turns, and forks that fork at its reply", async () => {
      const fixture = await createEngineFixture();
      fixture.model.replyIn("WHAT-NOW", "NESTED-ANSWER");
      fixture.model.replyIn("CHANGE-IT", "CODENAME-BIRCH");
      fixture.model.replyIn("LATER-TURN", "LATER-REPLY");
      fixture.model.reply("CODENAME-MAPLE");
      const sourceId = await fixture.webMessage({ text: "SET-MAPLE" });
      await fixture.drain();
      await fixture.webMessage({
        text: "LATER-TURN",
        threadId: sourceId,
      });
      await fixture.drain();

      const forkId = await fork(fixture, sourceId, "CODENAME-MAPLE");
      await fixture.webMessage({ text: "CHANGE-IT", threadId: forkId });
      await fixture.drain();
      const nestedId = await fork(fixture, forkId, "CODENAME-BIRCH");
      await fixture.webMessage({
        text: "WHAT-NOW",
        threadId: nestedId,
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

  describe("delivery:reader-fork-legacy-reply", () => {
    it("forks at a reply stored before replies named their source event", async () => {
      const fixture = await createEngineFixture();
      fixture.model.replyIn("WHAT-NOW", "FORK-ANSWER");
      fixture.model.reply("CODENAME-MAPLE");
      const sourceId = await fixture.webMessage({ text: "SET-MAPLE" });
      await fixture.drain();
      await testApp()
        .sql.db()
        .update(juniorThreadEvents)
        .set({ payload: sql`${juniorThreadEvents.payload} - 'sourceSeq'` })
        .where(
          and(
            eq(juniorThreadEvents.threadId, sourceId),
            eq(juniorThreadEvents.type, "message"),
          ),
        );

      const forkId = await fork(fixture, sourceId, "CODENAME-MAPLE");
      await fixture.webMessage({ text: "WHAT-NOW", threadId: forkId });
      await fixture.drain();

      const prompt = fixture.model
        .agentPrompts()
        .find((each) =>
          messageTexts(each).some((text) => text.includes("WHAT-NOW")),
        );
      expect(messageTexts(prompt!).join("\n")).toContain("CODENAME-MAPLE");
    });
  });

  describe("delivery:reader-fork-source-prompt-cache", () => {
    it("sends a Quick question of a Slack thread with its source's cached prefix and session", async () => {
      const fixture = await createEngineFixture();
      fixture.model.replyIn("CHANGE-IT", "CODENAME-BIRCH");
      fixture.model.reply("CODENAME-MAPLE");
      await fixture.mention({ text: "SET-MAPLE", ts: "100" });
      await fixture.drain();
      const sourceId = fixture.threadId("100");
      const [source] = fixture.model.agentPrompts();

      const forkId = await fork(fixture, sourceId, "CODENAME-MAPLE");
      await fixture.webMessage({ text: "CHANGE-IT", threadId: forkId });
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
    });
  });
});
