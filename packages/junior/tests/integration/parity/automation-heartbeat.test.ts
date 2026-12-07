// The heartbeat's claim of due Scheduled automation runs, on each engine:
// it starts each due run once, skips a recurring occurrence that is more
// than a day late to the next one, and drops a newer copy of a late one.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { TEST_CHANNEL_ID } from "../../fixtures/slack/factories/ids";

const DAY_SECONDS = 24 * 60 * 60;

/** A deferred tool's call, through executeTool. */
const call = (name: string, args: Record<string, unknown>): AgentStep => ({
  text: "",
  toolCalls: [
    { name: "executeTool", arguments: { tool_name: name, arguments: args } },
  ],
});

const createDaily = call("createAutomation", {
  instruction: "Post the standup reminder.",
  trigger: {
    type: "schedule",
    schedule: {
      kind: "recurring",
      frequency: "daily",
      time: "09:00",
      timezone: "UTC",
    },
  },
});

/** The first tool result of the prompt's last message, parsed. */
function firstResult(prompt: AgentPrompt | undefined): unknown {
  const last = prompt?.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return JSON.parse(String(block?.["content"]));
}

const automationSchema = z.object({
  automation: z.object({ id: z.string(), next_run_at: z.string() }),
});
const searchSchema = z.object({
  automations: z.array(z.object({ next_run_at: z.string() })),
});

describe.each(ENGINES)(
  "Scheduled automation heartbeat on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-heartbeat-claims-due-runs", () => {
      it("starts a due run once however many heartbeats see it", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          toolCalls: [{ name: "reply", arguments: { text: "Standup time." } }],
        });

        const id = await fixture.scheduledRunDue("Post the standup reminder.");
        await fixture.heartbeat();
        await fixture.drain();
        await fixture.heartbeat();
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(1);
        expect(fixture.slackMessages()).toEqual([
          {
            channel: TEST_CHANNEL_ID,
            text: expect.stringMatching(/^Standup time\./),
          },
        ]);
        expect(await fixture.automationRuns(id)).toEqual([
          expect.objectContaining({ status: "completed" }),
        ]);
      });

      it("skips a day-late occurrence to the next one, and deletes a newer copy", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(createDaily, createDaily, "Created.");
        await fixture.mention({ text: "remind us daily", ts: "create" });
        await fixture.drain();
        const prompts = fixture.model.agentPrompts();
        const first = automationSchema.parse(firstResult(prompts[1]));
        const copy = automationSchema.parse(firstResult(prompts[2]));

        await fixture.advanceTime(3 * DAY_SECONDS);
        await fixture.heartbeat();
        await fixture.drain();

        expect(fixture.model.agentRequests()).toBe(3);
        expect(fixture.slackMessages()).toHaveLength(1);
        expect(await fixture.automationRuns(first.automation.id)).toEqual([
          expect.objectContaining({
            status: "skipped",
            errorMessage: expect.stringContaining("more than 24 hours late"),
          }),
        ]);
        expect(await fixture.automationRuns(copy.automation.id)).toEqual([
          expect.objectContaining({
            status: "skipped",
            errorMessage: expect.stringContaining(
              `Duplicate stale scheduled automation was skipped without dispatch. Canonical task: ${first.automation.id}.`,
            ),
          }),
        ]);
        expect(await fixture.automationStatus(first.automation.id)).toBe(
          "active",
        );
        expect(await fixture.automationStatus(copy.automation.id)).toBe(
          "deleted",
        );
        // Its next run is the next 09:00 UTC after now.
        fixture.model.reply(
          call("searchAutomations", { query: first.automation.id }),
          "Listed.",
        );
        await fixture.mention({ text: "when is it next?", ts: "next" });
        await fixture.drain();
        const [listed] = searchSchema.parse(
          firstResult(fixture.model.agentPrompts()[4]),
        ).automations;
        const nextMs = Date.parse(listed!.next_run_at);
        expect(nextMs).toBeGreaterThan(Date.now());
        expect(nextMs - Date.now()).toBeLessThanOrEqual(DAY_SECONDS * 1000);
        expect(new Date(nextMs).toISOString()).toMatch(/T09:00:00\.000Z$/);
      });
    });
  },
);
