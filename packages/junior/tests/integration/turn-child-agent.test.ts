// Messages between agents on the core Turn engine. Placement drops a parent
// message that does not come from the Conversation's stored parent, as
// main's sender check does, and a child's message to its parent runs as the
// child Turn's Actor. tests/integration/parity/agent-teams.test.ts covers
// what both engines do.
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorTurnInbox } from "@/db/schema";
import { modelCalls } from "../fixtures/ai-emulator";
import { createEngineFixture } from "../fixtures/engine";
import { mockAgentGuardianModel } from "../fixtures/guardian-model";
import { createTurnHarness } from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";

const testApp = useAppContext();

describe("a parent message on core", () => {
  it.each([
    ["names a Conversation that is not its parent", "agent:someone-else"],
    ["names no parent", undefined],
  ])("is dropped when it %s", async (_case, parentConversationId) => {
    const harness = await createTurnHarness(testApp());
    onTestFinished(() => harness.close());

    const appended = await harness.append({
      text: "Do this instead.",
      source: {
        kind: "parent_message",
        ...(parentConversationId ? { parentConversationId } : undefined),
      },
      destination: null,
    });
    await harness.runUntilIdle();

    await expect(harness.inputTurn(appended)).resolves.toBeUndefined();
    const [input] = await harness.engineCtx.executor
      .db()
      .select({ droppedAt: juniorTurnInbox.droppedAt })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.conversationId, harness.conversationId));
    expect(input?.droppedAt).toBeInstanceOf(Date);
    await expect(modelCalls()).resolves.toHaveLength(0);
  });
});

describe("a child's message to its parent on core", () => {
  it("runs as the child Turn's Actor, apart from other Events", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    fixture.model.reply(
      {
        text: "",
        toolCalls: [{ name: "startAgent", arguments: { task: "TASK-NOTE." } }],
      },
      "Started.",
      "Noted.",
    );
    fixture.model.replyIn(
      "TASK-NOTE",
      {
        text: "",
        toolCalls: [
          { name: "messageAgent", arguments: { to: "parent", text: "NOTE." } },
        ],
      },
      "Done.",
    );
    const rootId = fixture.conversationId("1712345.000100");
    await fixture.mention({ text: "delegate", ts: "1712345.000100" });
    await fixture.drain();
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();

    const [person, message] = await fixture.turnInputs(rootId);
    expect(message?.payload).toMatchObject({
      actor: { platform: "slack", userId: TEST_USER_ID },
      agentUpdate: { senderConversationId: expect.stringMatching(/^agent:/) },
    });
    expect(message?.payload["actor"]).toEqual(person?.payload["actor"]);
    expect(message?.actorIdentityId).toBe(person?.actorIdentityId);
    // One Turn per author, never with Watch Events.
    expect(message?.groupKey).toMatch(
      new RegExp(`^${person?.actorIdentityId}:event:agent-invocation:slack:`),
    );
  });

  it("gives the parent's review the person's request as the instruction", async () => {
    const fixture = await createEngineFixture({
      engine: "core",
      experimental: { "guardian-agent": true },
    });
    const reviews = mockAgentGuardianModel();
    fixture.model.reply(
      {
        text: "",
        toolCalls: [
          {
            name: "startAgent",
            arguments: { name: "fixer", task: "TASK-FIX." },
          },
        ],
      },
      "Started.",
      {
        text: "",
        toolCalls: [
          { name: "messageAgent", arguments: { to: "fixer", text: "REBASE." } },
        ],
      },
      "Sent.",
    );
    fixture.model.replyIn(
      "TASK-FIX",
      {
        text: "",
        toolCalls: [
          {
            name: "messageAgent",
            arguments: { to: "parent", text: "CONFLICT." },
          },
        ],
      },
      "Waiting.",
      "Rebased.",
    );
    await fixture.mention({
      text: "fix the export bug and open a PR",
      ts: "1712345.000100",
    });
    await fixture.drain();
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();

    // The child's message starts the parent's Turn. It stays context, and
    // the person's own request is the instruction.
    const review = reviews.find((text) => text.includes("REBASE."));
    expect(review).toContain("[instruction] fix the export bug and open a PR");
    expect(review).not.toContain("[instruction] CONFLICT.");
  });
});

describe("a top-level agent's message on core", () => {
  it("runs in a Turn of its sender, apart from Watch Events", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    const other = fixture.conversationId("1712345.000900");
    const sender = fixture.conversationId("1712345.000100");
    fixture.model.replyIn("OTHER-ROOT", "Waiting.", "Noted.");
    fixture.model.replyIn(
      "delegate",
      {
        text: "",
        toolCalls: [
          { name: "messageAgent", arguments: { to: other, text: "NOTE." } },
        ],
      },
      "Sent.",
    );
    await fixture.mention({ text: "OTHER-ROOT", ts: "1712345.000900" });
    await fixture.drain();
    await fixture.mention({ text: "delegate", ts: "1712345.000100" });
    await fixture.drain();

    const message = (await fixture.turnInputs(other)).at(-1);
    expect(message?.groupKey).toMatch(
      new RegExp(`:event:agent-message:${sender}$`),
    );
  });
});
