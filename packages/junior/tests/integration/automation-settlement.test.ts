import { eq } from "drizzle-orm";
import { installTestClock } from "@sentry/junior-testing/clock";
import { describe, expect, it } from "vitest";
import { getDispatchStorageKey } from "@/chat/agent-dispatch/store";
import { AGENT_DISPATCH_MAX_AGE_MS } from "@/chat/agent-dispatch/work";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { useAppContext } from "../fixtures/app-context";
import { heldReply } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const testApp = useAppContext();

const REPLY = {
  text: "",
  toolCalls: [{ name: "reply", arguments: { text: "The weekly digest." } }],
};

async function runDispatchId(automationId: string): Promise<string> {
  const [run] = await testApp()
    .sql.db()
    .select({ dispatchId: juniorAutomationRuns.dispatchId })
    .from(juniorAutomationRuns)
    .where(eq(juniorAutomationRuns.automationId, automationId));
  if (!run?.dispatchId) throw new Error("The run has no dispatch");
  return run.dispatchId;
}

describe("Automation run settlement", { timeout: 60_000 }, () => {
  describe("product-features:auto-run-settlement-failures", () => {
    it("fails a run whose dispatch record disappeared", async () => {
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
      const held = heldReply(REPLY);
      fixture.model.reply(held);
      const id = await fixture.scheduledRunDue("Post the weekly digest.");
      await held.requested;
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
      const fixture = await createEngineFixture();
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
      const fixture = await createEngineFixture();
      fixture.failNextWake();
      const id = await fixture.scheduledRunDue("Post the weekly digest.");
      await fixture.drain();

      const [run] = await fixture.automationRuns(id);
      expect(run?.status).not.toBe("running");
      expect(await fixture.automationRunThreads(id)).toEqual([
        expect.any(String),
      ]);
    });
  });

  describe("product-features:auto-run-stopped", () => {
    const settle = async (fixture: Fixture) => {
      await fixture.drain();
      await fixture.heartbeat();
      await fixture.drain();
    };
    const STOPPED = {
      status: "stopped",
      resultMessageTs: null,
      errorMessage: null,
    };

    it("ends a stopped run with no alert, and starts the next one", async () => {
      const fixture = await createEngineFixture();
      await fixture.linkSlackUser();
      const held = heldReply(REPLY);
      fixture.model.reply(held, REPLY);
      const id = await fixture.scheduledRunDue("Post the weekly digest.", {
        repeats: true,
      });
      await held.requested;
      await fixture.stopAutomationRun(id);
      await settle(fixture);

      expect(await fixture.automationRuns(id)).toEqual([STOPPED]);
      expect(await fixture.automationStatus(id)).toBe("active");
      expect(await testApp().sql.db().select().from(juniorInboxItems)).toEqual(
        [],
      );
      const executions = await fixture.webRequest(
        `/api/automations/${id}/executions`,
        {},
      );
      expect(await executions.json()).toMatchObject({
        executions: [{ status: "stopped" }],
      });

      await fixture.webRequest(`/api/automations/${id}/run`, {
        method: "POST",
      });
      await settle(fixture);
      await settle(fixture);

      expect(
        (await fixture.automationRuns(id)).map((run) => run.status).sort(),
      ).toEqual(["completed", "stopped"]);
    });

    it("keeps a one-off Automation as completed when its run is stopped", async () => {
      const fixture = await createEngineFixture();
      await fixture.linkSlackUser();
      const held = heldReply(REPLY);
      fixture.model.reply(held);
      const id = await fixture.scheduledRunDue("Post the weekly digest.");
      await held.requested;
      await fixture.stopAutomationRun(id);
      await settle(fixture);

      expect(await fixture.automationRuns(id)).toEqual([STOPPED]);
      expect(await fixture.automationStatus(id)).toBe("completed");
    });
  });
});
