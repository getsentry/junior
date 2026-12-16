import { describe, expect, it } from "vitest";
import { heldReply } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { queueSlackApiError } from "../msw/handlers/slack-api";

const THREAD_TS = "1712345.000100";

const REACT_TWICE = {
  text: "",
  toolCalls: ["tada", ":Tada:"].map((emoji) => ({
    name: "executeTool",
    arguments: { tool_name: "addReaction", arguments: { emoji } },
  })),
};
const REACT_ONCE = {
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: { tool_name: "addReaction", arguments: { emoji: "tada" } },
    },
  ],
};
const NO_REPLY = {
  text: "",
  toolCalls: [{ name: "noReply", arguments: {} }],
};

type ReportData = { type: string; messageId?: string; role?: string };

async function threadReport(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
  threadId: string,
) {
  const response = await fixture.webRequest(
    `/api/threads/${encodeURIComponent(threadId)}`,
    {},
  );
  const report = (await response.json()) as {
    events: Array<{ data: ReportData }>;
  };
  const data = report.events.map((event) => event.data);
  return {
    personMessageId: data.find(
      (each) => each.type === "message" && each.role === "user",
    )?.messageId,
    reactions: data.filter((each) => each.type === "reaction_added"),
  };
}

describe("message reactions", () => {
  it("stores a reaction on the person's web message without Slack", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    fixture.model.reply(REACT_TWICE, NO_REPLY);

    const threadId = await fixture.webMessage({ text: "ship it" });
    await fixture.drain();

    const { personMessageId, reactions } = await threadReport(
      fixture,
      threadId,
    );
    expect(personMessageId).toEqual(expect.any(String));
    expect(reactions).toEqual([
      { type: "reaction_added", messageId: personMessageId, emoji: "tada" },
    ]);
  });

  it("stores a Slack reaction on the Message that Slack shows it on", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    fixture.model.reply(REACT_TWICE, NO_REPLY);

    await fixture.mention({ text: "ship it", ts: THREAD_TS });
    await fixture.drain();

    expect(fixture.slackReactionsShown(THREAD_TS)).toContain("tada");
    const { personMessageId, reactions } = await threadReport(
      fixture,
      fixture.conversationId(THREAD_TS),
    );
    expect(reactions).toEqual([
      { type: "reaction_added", messageId: personMessageId, emoji: "tada" },
    ]);
  });

  it("stores no reaction that Slack refuses to show", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    const reaction = heldReply(REACT_ONCE);
    fixture.model.reply(reaction, NO_REPLY);
    await fixture.mention({ text: "ship it", ts: THREAD_TS });
    await reaction.requested;

    queueSlackApiError("reactions.add", { error: "invalid_name" });
    reaction.release();
    await fixture.drain();

    const { reactions } = await threadReport(
      fixture,
      fixture.conversationId(THREAD_TS),
    );
    expect(reactions).toEqual([]);
  });
});
