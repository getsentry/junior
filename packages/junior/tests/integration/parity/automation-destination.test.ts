// Where a new Automation delivers, and the Annotation that its tool saves,
// on each engine.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const WEEKLY = {
  kind: "recurring",
  frequency: "weekly",
  time: "09:00",
  weekdays: ["monday"],
  timezone: "America/Los_Angeles",
};
const NO_LOCATION =
  "This Conversation has no channel or DM that an Automation can deliver to. Set destination to a public Slack channel, or ask from the Slack channel or DM where it should deliver.";
const NO_LINKED_SLACK =
  "An automation delivers to Slack, and your account has no linked Slack account in this workspace. Link Slack, or ask from the Slack channel where it should deliver.";

const createDigest = (destination?: string): AgentStep => ({
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: {
        tool_name: "createAutomation",
        arguments: {
          instruction: "Digest: Summarize open issues.",
          trigger: { type: "schedule", schedule: WEEKLY },
          ...(destination ? { destination } : undefined),
        },
      },
    },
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

const createdSchema = z.object({
  automation: z.object({
    id: z.string(),
    destination: z.object({
      id: z.string(),
      channel: z.string(),
      thread: z.null(),
    }),
  }),
});
const detailSchema = z.object({
  annotations: z.array(
    z.object({ key: z.string(), objectType: z.string(), label: z.string() }),
  ),
});

describe.each(ENGINES)(
  "Automation destination on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-create-destination-rules", () => {
      it("delivers to a thread's channel, and refuses a web Conversation without a Slack Location or account", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          createDigest(),
          "Done.",
          createDigest(),
          createDigest("#general"),
          "Web done.",
        );
        await fixture.mention({ text: "set up the digest", ts: THREAD_TS });
        await fixture.drain();
        await fixture.webMessage({ text: "set up the digest" });
        await fixture.drain();
        const [created, , noLocation, noAccount] = fixture.model
          .agentPrompts()
          .slice(1)
          .map(firstResult);

        expect(
          createdSchema.parse(JSON.parse(created!.content)).automation
            .destination,
        ).toEqual({ id: "T123:C0TEST", channel: "C0TEST", thread: null });
        expect(noLocation).toEqual({ content: NO_LOCATION, isError: true });
        expect(noAccount).toEqual({ content: NO_LINKED_SLACK, isError: true });
      });
    });

    describe("product-features:auto-tool-saves-automation-annotation", () => {
      it("saves the created Automation as the Conversation's Annotation", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(createDigest(), "Done.");
        await fixture.mention({ text: "set up the digest", ts: THREAD_TS });
        await fixture.drain();
        const [created] = fixture.model
          .agentPrompts()
          .slice(1)
          .map(firstResult);
        const { id } = createdSchema.parse(
          JSON.parse(created!.content),
        ).automation;
        const conversationId = fixture.conversationId(THREAD_TS);
        const detail = detailSchema.parse(
          await (
            await fixture.webRequest(
              `/api/conversations/${encodeURIComponent(conversationId)}`,
              { method: "GET" },
            )
          ).json(),
        );

        expect(detail.annotations).toEqual([
          { key: id, objectType: "automation", label: "Automation" },
        ]);
      });
    });
  },
);
