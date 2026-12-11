// How an Automation run that fails ends, on both Turn engines: the run
// stores the error that failed it, which the creator's alert shows.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { queueSlackApiError } from "../../msw/handlers/slack-api";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const testApp = useAppContext();

// A Scheduled automation comes due and its run ends. The next heartbeat
// records the settled dispatch on the run. Returns the Automation's id.
async function runToEnd(fixture: Fixture): Promise<string> {
  const automationId = await fixture.scheduledRunDue("Post the weekly digest.");
  await fixture.drain();
  await fixture.heartbeat();
  await fixture.drain();
  return automationId;
}

// A plugin whose tools hook throws while `state.broken`, so each try of a
// run fails before the model.
function brokenToolsPlugin(state: { broken: boolean }) {
  return defineJuniorPlugin({
    manifest: {
      name: "broken",
      displayName: "Broken",
      description: "Fails to list its tools",
    },
    hooks: {
      tools: () => {
        if (state.broken) {
          throw new Error("broken tools hook");
        }
        return {};
      },
    },
  });
}

describe.each(ENGINES)(
  "Automation run failures on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-run-failure-error", () => {
      it("stores the error of a run that throws on each try, and the creator's alert shows it", async () => {
        const tools = { broken: false };
        const fixture = await createEngineFixture({
          engine,
          plugins: [brokenToolsPlugin(tools)],
        });
        // A mention gives the creator a User, who gets the alert.
        fixture.model.reply("Hi.");
        await fixture.mention({ text: "Hello.", ts: "hello" });
        await fixture.drain();
        tools.broken = true;
        fixture.model.reply("The weekly digest.");

        const automationId = await runToEnd(fixture);
        await fixture.heartbeat();
        await fixture.drain();

        expect(await fixture.automationRuns(automationId)).toEqual([
          {
            status: "failed",
            resultMessageTs: null,
            errorMessage: "broken tools hook",
          },
        ]);
        expect(
          (await testApp().sql.db().select().from(juniorInboxItems)).map(
            (item) => item.body,
          ),
        ).toEqual(["Last run failed: broken tools hook"]);
      });

      it("stores the provider's error of a run whose model request fails", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          error: { status: 400, message: "Bad request" },
        });

        const automationId = await runToEnd(fixture);

        expect(await fixture.automationRuns(automationId)).toEqual([
          {
            status: "failed",
            resultMessageTs: null,
            errorMessage: expect.stringMatching(
              /^400 \{"type":"error","error":\{"type":"invalid_request_error","message":"Bad request"\}/,
            ),
          },
        ]);
      });
    });

    describe("product-features:auto-run-refused-post-fails", () => {
      it("fails a run whose outcome post Slack refuses, and the creator's alert shows Slack's error", async () => {
        const fixture = await createEngineFixture({ engine });
        // A mention gives the creator a User, who gets the alert.
        fixture.model.reply("Hi.");
        await fixture.mention({ text: "Hello.", ts: "hello" });
        await fixture.drain();
        fixture.model.reply({
          text: "",
          toolCalls: [
            { name: "reply", arguments: { text: "The weekly digest." } },
          ],
        });
        // Each try of main's run posts again, so Slack refuses each.
        for (let post = 0; post < 10; post += 1) {
          queueSlackApiError("chat.postMessage", {
            error: "channel_not_found",
          });
        }

        const automationId = await runToEnd(fixture);
        await fixture.heartbeat();
        await fixture.drain();

        expect(await fixture.automationRuns(automationId)).toEqual([
          {
            status: "failed",
            resultMessageTs: null,
            errorMessage: "An API error occurred: channel_not_found",
          },
        ]);
        expect(
          (await testApp().sql.db().select().from(juniorInboxItems)).map(
            (item) => item.body,
          ),
        ).toEqual([
          "Last run failed: An API error occurred: channel_not_found",
        ]);
      });
    });
  },
);
