// What the Conversation API shows for a Turn that failed, on each engine.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { acceptedConversationMessageSchema } from "@/api/schema/conversation-create";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const ALICE = "alice@example.com";
const POST_JSON = {
  method: "POST",
  headers: { "content-type": "application/json" },
};

const eventPageSchema = z.object({
  events: z.array(z.object({ data: z.looseObject({ type: z.string() }) })),
});
const detailSchema = z.object({ status: z.string() });

describe.each(ENGINES)(
  "a failed Turn's report on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("delivery:reader-api-turn-failed-sentry-link", () => {
      it("shows the failed Turn's failure code and Sentry event id, and the Conversation as failed", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          error: { status: 400, message: "MODEL-REFUSED" },
        });
        const accepted = acceptedConversationMessageSchema.parse(
          await (
            await fixture.dashboardRequest(ALICE, "/api/conversations", {
              ...POST_JSON,
              body: JSON.stringify({ idempotencyKey: "web-1", message: "Hi." }),
            })
          ).json(),
        );
        await fixture.drain();

        const path = `/api/conversations/${accepted.conversationId}`;
        const page = eventPageSchema.parse(
          await (
            await fixture.dashboardRequest(
              ALICE,
              `${path}/events?event=0&limit=50`,
            )
          ).json(),
        );
        const lifecycle = page.events
          .map(({ data }) => data)
          .filter(({ type }) => type === "turn_lifecycle");
        expect(lifecycle).toEqual([
          expect.objectContaining({ state: "started" }),
          expect.objectContaining({
            state: "failed",
            failureCode: "model_execution_failed",
            failureReason: "invalid_request",
            eventId: expect.stringMatching(/^[0-9a-f]{32}$/),
          }),
        ]);
        expect(
          detailSchema.parse(
            await (await fixture.dashboardRequest(ALICE, path)).json(),
          ).status,
        ).toBe("failed");
      });
    });

    describe("delivery:reader-status-failed-turn-needs-input", () => {
      it("reads working while a web message waits, failed after its Turn fails, and done after a later Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({
          text: "",
          error: { status: 400, message: "MODEL-REFUSED" },
        });
        fixture.model.reply("Hello.");
        const status = async (conversationId: string) =>
          detailSchema.parse(
            await (
              await fixture.dashboardRequest(
                ALICE,
                `/api/conversations/${conversationId}`,
              )
            ).json(),
          ).status;
        const post = async (path: string, body: Record<string, string>) =>
          acceptedConversationMessageSchema.parse(
            await (
              await fixture.dashboardRequest(ALICE, path, {
                ...POST_JSON,
                body: JSON.stringify(body),
              })
            ).json(),
          );
        let conversationId = "";
        await fixture.together(async () => {
          ({ conversationId } = await post("/api/conversations", {
            idempotencyKey: "web-1",
            message: "Hi.",
          }));
          expect(await status(conversationId)).toBe("working");
        });
        await fixture.drain();
        expect(await status(conversationId)).toBe("failed");

        await post(
          `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
          {
            idempotencyKey: "web-2",
            message: "Again.",
          },
        );
        await fixture.drain();
        expect(await status(conversationId)).toBe("done");
      });
    });
  },
);
