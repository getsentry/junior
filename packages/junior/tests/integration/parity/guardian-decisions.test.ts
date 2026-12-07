// What each Guardian decision does to a reviewed call, on each engine: an
// allow runs it, an ask or a deny does not and tells the model what to do
// instead, an Automation run gets a deny for an ask, each call of a step is
// reviewed alone before it runs, and the Conversation pays for each review.
import { describe, expect, it } from "vitest";
import { conversationDetailReportSchema } from "@/api/schema";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import {
  ASK_REASON,
  DENIED_REASON,
  mockGuardianModel,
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

const NO_CONFIRMATION_REASON =
  "No person can confirm this action in this run, so do not ask for confirmation.";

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

    describe("tools-guardian:no-person-ask-becomes-deny", () => {
      it("turns an ask into a deny in a scheduled Automation run, and says no one can confirm", async () => {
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
          `${DENIAL}\nReason: ${ASK_REASON} ${NO_CONFIRMATION_REASON}`,
        ]);
      });
    });

    describe("tools-guardian:reviewed-tools-sequential", () => {
      it("reviews each call of a step alone, right before it runs", async () => {
        const reviews = mockGuardianModel(["allow", "allow"]);
        // How many reviews Guardian got when each call ran.
        const reviewedBefore: number[] = [];
        const ledger = ledgerPlugin(() => reviewedBefore.push(reviews.length));
        const fixture = await createEngineFixture({
          engine,
          plugins: [ledger.plugin],
        });
        fixture.model.reply(writeEntries("first", "second"), DONE);

        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        expect(ledger.written).toEqual(["first", "second"]);
        expect(reviewedBefore).toEqual([1, 2]);
        expect(reviews.map((review) => review["input"])).toEqual([
          { entry: "first" },
          { entry: "second" },
        ]);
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

        const conversationId = await fixture.webMessage({ text: ASK });
        await fixture.drain();

        const detail = conversationDetailReportSchema.parse(
          await (
            await fixture.webRequest(
              `/api/conversations/${encodeURIComponent(conversationId)}`,
              {},
            )
          ).json(),
        );
        const reviewed = (await fixture.events(conversationId)).filter(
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
        expect(detail.auxiliaryCosts?.operations).toContainEqual({
          costUsd,
          events: 1,
          name: "guardian_action_reviewed",
          namespace: "junior",
        });
      });
    });
  },
);
