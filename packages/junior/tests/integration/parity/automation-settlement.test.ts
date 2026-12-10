// How the heartbeat settles a Scheduled automation's run on each engine
// when its dispatch goes wrong: the record is gone, the work never ends,
// the Automation was deleted meanwhile, or the queue refused the dispatch.
import { eq } from "drizzle-orm";
import { installTestClock } from "@sentry/junior-testing/clock";
import { describe, expect, it } from "vitest";
import { getDispatchStorageKey } from "@/chat/agent-dispatch/store";
import { AGENT_DISPATCH_MAX_AGE_MS } from "@/chat/agent-dispatch/work";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { useAppContext } from "../../fixtures/app-context";
import { heldReply } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const testApp = useAppContext();

const REPLY = {
  text: "",
  toolCalls: [{ name: "reply", arguments: { text: "The weekly digest." } }],
};

/** The dispatch that the Automation's one run started. */
async function runDispatchId(automationId: string): Promise<string> {
  const [run] = await testApp()
    .sql.db()
    .select({ dispatchId: juniorAutomationRuns.dispatchId })
    .from(juniorAutomationRuns)
    .where(eq(juniorAutomationRuns.automationId, automationId));
  if (!run?.dispatchId) throw new Error("The run has no dispatch");
  return run.dispatchId;
}

describe.each(ENGINES)(
  "Automation run settlement on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-run-settlement-failures", () => {
      it("fails a run whose dispatch record disappeared", async () => {
        const fixture = await createEngineFixture({ engine });
        const held = heldReply(REPLY);
        fixture.model.reply(held);
        const id = await fixture.scheduledRunDue("Post the weekly digest.");
        await held.requested;
        await fixture.state.delete(
          getDispatchStorageKey(await runDispatchId(id)),
        );
        await fixture.settleNewWork(() => fixture.heartbeat());
        const runs = await fixture.automationRuns(id);
        held.release();
        await fixture.drain();

        expect(runs).toEqual([
          {
            status: "failed",
            resultMessageTs: null,
            errorMessage: "Scheduled automation dispatch record is missing.",
          },
        ]);
      });

      it("fails a run whose dispatch does not finish within a day", async () => {
        const fixture = await createEngineFixture({ engine });
        const held = heldReply(REPLY);
        fixture.model.reply(held);
        const id = await fixture.scheduledRunDue("Post the weekly digest.");
        await held.requested;
        // A day passes while the run's model request still waits.
        installTestClock().set(Date.now() + AGENT_DISPATCH_MAX_AGE_MS + 60_000);
        await fixture.settleNewWork(() => fixture.heartbeat());
        const runs = await fixture.automationRuns(id);
        held.release();
        await fixture.drain();

        expect(runs).toEqual([
          {
            status: "failed",
            resultMessageTs: null,
            errorMessage:
              "Scheduled automation run did not finish within 24 hours.",
          },
        ]);
      });

      it("settles a run whose Scheduled automation was deleted while it ran", async () => {
        const fixture = await createEngineFixture({ engine });
        await fixture.linkSlackUser();
        const held = heldReply(REPLY);
        fixture.model.reply(held);
        const id = await fixture.scheduledRunDue("Post the weekly digest.");
        await held.requested;
        await fixture.webRequest(`/api/automations/${id}`, {
          method: "DELETE",
        });
        held.release();
        await fixture.drain();
        await fixture.heartbeat();
        await fixture.drain();

        expect(await fixture.automationStatus(id)).toBe("deleted");
        expect(await fixture.automationRuns(id)).toEqual([
          {
            status: "completed",
            resultMessageTs: expect.any(String),
            errorMessage: null,
          },
        ]);
      });

      it("keeps a run's Conversation when its dispatch fails after the link", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.failNextWake();
        const id = await fixture.scheduledRunDue("Post the weekly digest.");
        await fixture.drain();

        const [run] = await fixture.automationRuns(id);
        expect(run?.status).not.toBe("running");
        expect(await fixture.automationRunConversations(id)).toEqual([
          expect.any(String),
        ]);
      });
    });
  },
);
