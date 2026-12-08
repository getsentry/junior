// What an agent may change in the Inbox, on each engine: a private item of
// another Conversation and an Automation alert are refused, and a replay of
// an askUserQuestion call after its worker died adds no second item.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { executeTool, toolResults } from "../../fixtures/agent-teams";
import type { AgentStep } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const testApp = useAppContext();

const ASK: AgentStep = {
  text: "",
  toolCalls: [
    {
      name: "askUserQuestion",
      arguments: {
        questions: [
          {
            question: "Ship it?",
            header: "Ship",
            options: [
              { label: "Ship (Recommended)", description: "Ship now." },
              { label: "Hold", description: "Wait a day." },
            ],
          },
        ],
      },
    },
  ],
};
const SAME_ASK: AgentStep = {
  text: "",
  toolCalls: [{ ...ASK.toolCalls![0]!, id: "toolu_ask" }],
};
const askResultSchema = z.object({ item: z.object({ id: z.string() }) });
const NO_REPLY: AgentStep = {
  text: "",
  toolCalls: [{ name: "noReply", arguments: {} }],
};
// Past both engines' worker leases, so the heartbeat takes the work over.
const WORKER_LEASE_GONE_SECONDS = 601;

const inboxItems = async (ownerId?: string) =>
  await testApp()
    .sql.db()
    .select()
    .from(juniorInboxItems)
    .where(ownerId ? eq(juniorInboxItems.ownerId, ownerId) : undefined);

/** A Turn in the channel that closes the item with `id`. */
const closeStep = (id: () => string): AgentStep => ({
  text: "",
  toolCalls: [
    executeTool("updateInboxItem", () => ({
      id: id(),
      status: "done",
      reason: "It shipped.",
    })),
  ],
});

describe.each(ENGINES)(
  "Inbox agent changes on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:inbox-agent-change-refusals", () => {
      it("refuses to close a DM's private item from a channel Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(ASK, NO_REPLY);
        await fixture.directMessage({ text: "Can we ship?", ts: "dm" });
        await fixture.drain();
        const [item] = await inboxItems(fixture.conversationId("dm", "dm"));
        fixture.model.reply(
          closeStep(() => item!.id),
          "Could not.",
        );
        await fixture.mention({ text: "close the ship question", ts: "pub" });
        await fixture.drain();

        expect(toolResults(fixture.model.agentPrompts()[3])).toEqual([
          expect.stringContaining("is not found"),
        ]);
        expect(await inboxItems(item!.ownerId)).toEqual([
          expect.objectContaining({ status: "open" }),
        ]);
      });

      it("refuses to close an Automation alert", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          "Hi.",
          {
            text: "",
            toolCalls: [
              {
                name: "reportBlocked",
                arguments: { missing: "A GitHub account is not connected." },
              },
            ],
          },
          closeStep(() => alertId),
          "Could not.",
        );
        let alertId = "";
        await fixture.mention({ text: "Hello.", ts: "hello" });
        await fixture.drain();
        await fixture.scheduledRunDue("Post the weekly digest.");
        await fixture.drain();
        await fixture.heartbeat();
        await fixture.drain();
        const [alert] = await inboxItems();
        alertId = alert!.id;
        await fixture.mention({ text: "close the alert", ts: "close" });
        await fixture.drain();

        expect(toolResults(fixture.model.agentPrompts().at(-1))).toEqual([
          expect.stringContaining("It is an Automation alert"),
        ]);
        expect(await inboxItems()).toEqual([
          expect.objectContaining({ ownerKind: "automation", status: "open" }),
        ]);
      });
    });

    describe("product-features:inbox-ask-replay-adds-no-second-item", () => {
      it("adds one item when its worker dies after the ask and the call runs again", async () => {
        let fixture!: Awaited<ReturnType<typeof createEngineFixture>>;
        let lost = false;
        // The worker dies after the ask commits its item, before the
        // Turn saves the call's result.
        const crash = defineJuniorPlugin({
          manifest: {
            name: "crash",
            displayName: "Crash",
            description: "Kills the worker after the first ask",
          },
          hooks: {
            afterToolExecute: async ({ tool }) => {
              if (tool.name !== "askUserQuestion" || lost) return;
              lost = true;
              await fixture.loseWorker();
            },
          },
        });
        fixture = await createEngineFixture({ engine, plugins: [crash] });
        // Main asks the model again, and core replays the call: either way
        // the call has the same id, as a replay of it does.
        fixture.model.reply(SAME_ASK, SAME_ASK, NO_REPLY);
        await fixture.mention({ text: "Can we ship?", ts: "root" });
        await fixture.drain();
        await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
        await fixture.heartbeat();
        await fixture.drain();

        const items = await inboxItems(fixture.conversationId("root"));
        expect(lost).toBe(true);
        expect(items).toEqual([expect.objectContaining({ status: "open" })]);
        // Each run of the call returns the one item.
        const results = fixture.model.agentPrompts().flatMap(toolResults);
        expect(results.length).toBeGreaterThan(0);
        expect(
          results.map((result) => askResultSchema.parse(JSON.parse(result))),
        ).toEqual(results.map(() => ({ item: { id: items[0]!.id } })));
      });
    });
  },
);
