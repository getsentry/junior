// What each Guardian decision does to a reviewed call, on each engine: an
// allow runs it, an ask or a deny does not and tells the model what to do
// instead, an Automation run keeps an ask, the calls of a step are reviewed
// at the same time and each runs after its own review, and the Conversation
// pays for each review.
import { describe, expect, it } from "vitest";
import { threadDetailReportSchema } from "@/api/schema";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  ASK_REASON,
  DENIED_REASON,
  type GuardianReview,
  mockGuardianModel,
  reviewHold,
} from "../../fixtures/guardian-model";
import { ledgerPlugin, writeEntries } from "../../fixtures/ledger-plugin";

const THREAD_TS = "1712345.000100";
const ASK = "Write the standup notes to the ledger.";
const DONE = "Written.";

// The text that the model gets for an ask, from the gate's instructions.
const CONFIRMATION = [
  "The action was not executed because explicit user confirmation is required.",
  "Do not retry it, or get the same outcome another way, until the user explicitly confirms this exact action.",
  "If the work that the user asked for needs this action, ask for that confirmation now, the way your instructions say to ask. Name the exact action, target, and material side effects. Otherwise, drop the action, and do not ask about it.",
  "Do not mention Guardian, the runtime, policy, or internal review mechanics.",
].join("\n");

// The text that the model gets for a deny.
const DENIAL = [
  "This action was rejected due to unacceptable risk.",
  "The agent must not attempt the same outcome through a workaround, indirect execution, or policy circumvention.",
  "If the reason is missing or withheld authorization and exact confirmation could make the action allowable, ask for that confirmation now, the way your instructions say to ask. Name the exact action, target, and material side effects.",
  "Proceed only with a materially safer alternative. Otherwise, explain the specific risk the way your instructions say to report, without mentioning Guardian or internal review mechanics.",
].join("\n");

describe.each(ENGINES)(
  "Guardian decisions on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("tools-guardian:ordinary-work-runs", () => {
      it("runs a reviewed write that Guardian allows, with no question", async () => {
        mockGuardianModel(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("standup notes"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(ledger.written).toEqual(["standup notes"]);
        const prompts = fixture.model.agentPrompts();
        expect(toolResults(prompts[1])).toEqual([
          '{"written":"standup notes"}',
        ]);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([DONE]);
      });
    });

    describe("tools-guardian:ask-blocks-and-asks-once", () => {
      it("does not run a call that Guardian asks about, and tells the model to ask for it", async () => {
        mockGuardianModel(["ask"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("standup notes"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(ledger.written).toEqual([]);
        expect(toolResults(fixture.model.agentPrompts()[1])).toEqual([
          `${CONFIRMATION}\nReason: ${ASK_REASON}`,
        ]);
      });
    });

    describe("tools-guardian:deny-blocks-and-explains", () => {
      it("does not run a call that Guardian denies, and tells the model not to work around it", async () => {
        mockGuardianModel(["deny"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("standup notes"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(ledger.written).toEqual([]);
        expect(toolResults(fixture.model.agentPrompts()[1])).toEqual([
          `${DENIAL}\nReason: ${DENIED_REASON}`,
        ]);
      });
    });

    describe("tools-guardian:automation-ask-stays-ask", () => {
      it("keeps an ask in a scheduled Automation run, so the run asks the person", async () => {
        mockGuardianModel(["ask"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("digest"), {
          text: "",
          toolCalls: [
            { name: "reply", arguments: { text: "The digest is not posted." } },
          ],
        });

        await fixture.scheduledRunDue("Write the weekly digest to the ledger.");
        await fixture.drain();
        await fixture.heartbeat();
        await fixture.drain();

        expect(ledger.written).toEqual([]);
        expect(toolResults(fixture.model.agentPrompts()[1])).toEqual([
          `${CONFIRMATION}\nReason: ${ASK_REASON}`,
        ]);
      });
    });

    describe("tools-guardian:reviewed-tools-parallel", () => {
      it("reviews the calls of a step at the same time, and runs each right after its own review", async () => {
        let reviews: GuardianReview[] = [];
        // The inputs that Guardian had reviewed when each entry was written.
        const reviewedWhenWritten = new Map<string, unknown[]>();
        const ledger = ledgerPlugin((entry) =>
          reviewedWhenWritten.set(
            entry,
            reviews.map((review) => review.action["input"]),
          ),
        );
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("first", "second"), DONE);
        // After the engine fixture, so its handler answers each review
        // before the AI Gateway fixture can queue it behind other requests.
        const hold = reviewHold(2);
        reviews = mockGuardianModel(["allow", "allow"], hold.wait);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect([...ledger.written].sort()).toEqual(["first", "second"]);
        expect(reviews).toHaveLength(2);
        // Neither review was answered before the other one had started.
        expect(hold.arrivedWhenAnswered).toEqual([2, 2]);
        for (const entry of ["first", "second"]) {
          expect(reviewedWhenWritten.get(entry)).toContainEqual({ entry });
        }
      });
    });

    describe("tools-guardian:guardian-cost-counted", () => {
      it("counts the cost of each review in the Conversation's usage", async () => {
        mockGuardianModel(["allow"]);
        const ledger = ledgerPlugin();
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("standup notes"), DONE);

        const threadId = await fixture.webMessage({ text: ASK });
        await fixture.drain();

        const detail = threadDetailReportSchema.parse(
          await (
            await fixture.webRequest(
              `/api/threads/${encodeURIComponent(threadId)}`,
              {},
            )
          ).json(),
        );
        const reviewed = (await fixture.events(threadId)).filter(
          (event) => event.type === "guardian_action_reviewed",
        );
        expect(reviewed).toEqual([
          expect.objectContaining({
            payload: expect.objectContaining({
              costUsd: expect.any(Number),
            }),
          }),
        ]);
        const costUsd = Number(reviewed[0]!.payload["costUsd"]);
        expect(costUsd).toBeGreaterThan(0);
        // Usage totals are stored as whole micro-USD, so the float can differ.
        expect(detail.auxiliaryCosts?.operations).toContainEqual({
          costUsd: expect.closeTo(costUsd, 9),
          events: 1,
          name: "guardian_action_reviewed",
          namespace: "junior",
        });
      });
    });
  },
);
