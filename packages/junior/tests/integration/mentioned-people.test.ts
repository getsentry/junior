import { inArray } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { juniorIdentities } from "@/db/schema";
import { usersInfoOk } from "../fixtures/slack/factories/api";
import { mswServer } from "../msw/server";
import { describe, expect, it } from "vitest";
import { heldReply, messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";

const testApp = useAppContext();

describe("Mentioned people", { timeout: 60_000 }, () => {
  describe("model-prompt:mentioned-people", () => {
    it("names each mentioned person that Junior knows, and leaves out the rest", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("Hi.", "Asked.");
      await fixture.mention({ text: "hi", ts: "1712345.000100" });
      await fixture.drain();

      await fixture.webMessage({
        text: `Ask <@${TEST_USER_ID}> and <@U0NOBODY> to review it.`,
      });
      await fixture.drain();

      const context = messageTexts(fixture.model.agentPrompts().at(-1)!)
        .filter((text) => text.startsWith("<runtime-turn-context>"))
        .join("\n");
      expect(context).toContain("The people that this request mentions:");
      expect(context).toContain(`- &lt;@${TEST_USER_ID}&gt;: Test User`);
      expect(context).not.toContain("U0NOBODY");
    });
  });

  it("stores the names of people and bots that a Slack message or a reply mentions", async () => {
    mswServer.use(
      http.get("https://slack.com/api/users.info", ({ request }) => {
        const userId = new URL(request.url).searchParams.get("user") ?? "";
        return HttpResponse.json(
          usersInfoOk({
            userId,
            realName: `Name of ${userId}`,
            isBot: userId === "U0ROBOT",
          }),
        );
      }),
    );
    const fixture = await createEngineFixture();
    const step = heldReply("I asked <@U0REPLIED> too.");
    fixture.model.reply(step);
    const stored = async () =>
      Object.fromEntries(
        (
          await testApp()
            .sql.db()
            .select({
              id: juniorIdentities.providerSubjectId,
              kind: juniorIdentities.kind,
              name: juniorIdentities.displayName,
            })
            .from(juniorIdentities)
            .where(
              inArray(juniorIdentities.providerSubjectId, [
                "U0ASKED",
                "U0REPLIED",
                "U0ROBOT",
              ]),
            )
        ).map(({ id, kind, name }) => [id, { kind, name }]),
      );
    const asked = {
      U0ASKED: { kind: "user", name: "Name of U0ASKED" },
      U0ROBOT: { kind: "service", name: "Name of U0ROBOT" },
    };

    await fixture.mention({
      text: "ask <@U0ASKED> and <@U0ROBOT>",
      ts: "1712345.000100",
    });
    await step.requested;
    expect(await stored()).toEqual(asked);

    step.release();
    await fixture.drain();
    expect(await stored()).toEqual({
      ...asked,
      U0REPLIED: { kind: "user", name: "Name of U0REPLIED" },
    });
  });
});
