// When action review asks the person to confirm and the model then ends
// with nothing that anyone sees, the run goes on once, so the person hears
// what to confirm.
import { describe, expect, it } from "vitest";
import { LOST_WORKER } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import { ticketsPlugin } from "../../fixtures/tickets-plugin";

const THREAD_TS = "1712345.000100";
const QUESTION = "Should I file the ticket?";

const call = (name: string) => ({
  text: "",
  toolCalls: [{ name, arguments: {} }],
});

describe.each(ENGINES)(
  "Action confirmation on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:action-confirmation-continuation", () => {
      it("goes on once after an ask that the model answered with nothing", async () => {
        mockGuardianModel(["ask"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ticketsPlugin],
        });
        // The emulator sends no reply without an event, so a space stands
        // for none.
        fixture.model.reply(call("tickets_file"), " ", QUESTION);

        await fixture.mention({ text: "Look at the ticket.", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([QUESTION]);
        expect(fixture.model.agentPrompts()).toHaveLength(3);
      });

      it("goes on once after an ask that the model ended with noReply", async () => {
        mockGuardianModel(["ask"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ticketsPlugin],
        });
        fixture.model.reply(call("tickets_file"), call("noReply"), QUESTION);

        await fixture.mention({ text: "Look at the ticket.", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([QUESTION]);
        expect(fixture.model.agentPrompts()).toHaveLength(3);
      });

      it("goes on only once", async () => {
        mockGuardianModel(["ask"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ticketsPlugin],
        });
        fixture.model.reply(
          call("tickets_file"),
          call("noReply"),
          call("noReply"),
        );

        await fixture.mention({ text: "Look at the ticket.", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
        expect(fixture.model.agentPrompts()).toHaveLength(3);
      });

      it("goes on only once after an empty reply and then noReply", async () => {
        mockGuardianModel(["ask"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ticketsPlugin],
        });
        fixture.model.reply(call("tickets_file"), " ", call("noReply"));

        await fixture.mention({ text: "Look at the ticket.", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([]);
        expect(fixture.model.agentPrompts()).toHaveLength(3);
      });

      it("still goes on when the first try lost its worker", async () => {
        mockGuardianModel(["ask"]);
        const fixture = await createEngineFixture({
          engine,
          plugins: [ticketsPlugin],
        });
        fixture.model.reply(call("tickets_file"), LOST_WORKER, " ", QUESTION);

        await fixture.mention({ text: "Look at the ticket.", ts: THREAD_TS });
        await fixture.drain();
        // Past both engines' worker leases, so the heartbeat takes it over.
        await fixture.advanceTime(601);
        await fixture.heartbeat();
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([QUESTION]);
      });
    });
  },
);
