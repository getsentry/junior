import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import {
  threadPendingMessagesReportSchema,
  steerThreadPendingMessagesResponseSchema,
} from "@/api/schema";
import {
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
} from "@/threads/web-input";
import { legacyWebActorUserId } from "@/threads/legacy-web-actor-id";
import { createThreadFixture } from "../../../fixtures/thread";
import { signedInViewer } from "../../../fixtures/user";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

function apiFor(email: string) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (context, next) => {
    context.set("viewer", await signedInViewer(testApp(), email));
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return app;
}

describe("conversation steer pending messages API", () => {
  it("lets only the author's participant session steer a queued web message", async () => {
    const { actor, conversationStore, queue, state } =
      await createThreadFixture(testApp());
    const created = await createAndEnqueueThread(
      testApp(),
      { actor, idempotencyKey: "steer-api-root", message: "first" },
      { conversationStore, queue, state },
    );
    const queued = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor,
        conversationId: created.conversationId,
        idempotencyKey: "steer-api-second",
        message: "second",
      },
      { conversationStore, queue, state },
    );
    // Input queued before web Actors used the User id stores the legacy id.
    const legacyQueued = await appendAndEnqueueWebMessage(
      testApp(),
      {
        actor: { ...actor, userId: legacyWebActorUserId(actor.email) },
        conversationId: created.conversationId,
        idempotencyKey: "steer-api-legacy",
        message: "legacy",
      },
      { conversationStore, queue, state },
    );
    const path = `http://localhost/api/conversations/${encodeURIComponent(created.conversationId)}/queued-messages`;
    const steer = (email: string) =>
      apiFor(email).request(`${path}/steer`, {
        body: JSON.stringify({
          inboundMessageIds: [queued.messageId, legacyQueued.messageId],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

    expect((await steer("mallory@example.com")).status).toBe(403);

    const response = await steer(actor.email);
    expect(response.status).toBe(200);
    expect(
      steerThreadPendingMessagesResponseSchema.parse(await response.json())
        .steeredInboundMessageIds,
    ).toEqual([queued.messageId, legacyQueued.messageId]);

    const report = threadPendingMessagesReportSchema.parse(
      await (await apiFor(actor.email).request(path)).json(),
    );
    expect(
      report.messages.map((message) => [message.text, message.delivery]),
    ).toEqual([
      ["first", "defer"],
      ["second", "interrupt"],
      ["legacy", "interrupt"],
    ]);
  });
});
