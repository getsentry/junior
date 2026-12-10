// A plugin that starts work for a linked person's Identity, on each engine:
// one public Conversation that runs a Turn on the person's request.
import {
  defineJuniorPlugin,
  type RouteRegistrationHookContext,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { useAppContext } from "../../fixtures/app-context";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { seedLinkedPerson } from "../../fixtures/slack-user";

const testApp = useAppContext();

describe.each(ENGINES)(
  "Identity dispatch on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:plugin-identity-dispatch", () => {
      it("starts one public Conversation for a linked Slack member, once", async () => {
        let agent!: RouteRegistrationHookContext["agent"];
        const demo = defineJuniorPlugin({
          manifest: { name: "demo", displayName: "Demo", description: "Demo" },
          hooks: {
            routes(ctx) {
              agent = ctx.agent;
              return [];
            },
          },
        });
        const fixture = await createEngineFixture({ engine, plugins: [demo] });
        fixture.model.reply("Issue 7 looks fine.");
        await seedLinkedPerson(testApp(), {
          email: "requester@example.com",
          linked: { provider: "demo", subjectId: "1001" },
          slackUserId: "U123",
        });
        const request = {
          idempotencyKey: "delivery-1",
          input: "Look at demo issue 7.",
          subjectId: "1001",
        };

        const result = await agent.dispatchForIdentity(request);
        await fixture.drain();
        const again = await agent.dispatchForIdentity(request);
        await fixture.drain();

        expect(result).toEqual({
          conversationId: expect.stringMatching(/^local:web:/),
          status: "created",
        });
        expect(again).toEqual({ ...result, status: "already_exists" });
        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(1);
        expect(messageTexts(prompts[0]!).join("\n")).toContain(
          "Look at demo issue 7.",
        );
        const { conversationId } = z
          .object({ conversationId: z.string() })
          .parse(result);
        const replies = (await fixture.events(conversationId)).flatMap(
          (event) =>
            event.type === "message" && event.payload["role"] === "assistant"
              ? [event.payload["text"]]
              : [],
        );
        expect(replies).toEqual(["Issue 7 looks fine."]);
      });
    });
  },
);
