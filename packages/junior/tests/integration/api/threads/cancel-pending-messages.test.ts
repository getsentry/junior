import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { createThreadFixture } from "../../../fixtures/thread";
import { signedInViewer } from "../../../fixtures/user";
import { useAppContext } from "../../../fixtures/app-context";
import { useAcceptingQueue } from "../../../fixtures/accepting-queue";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

describe("conversation cancel pending messages API", () => {
  it("returns 404 for unknown conversations", async () => {
    await createThreadFixture(testApp());
    const app = new Hono<{ Variables: JuniorApiVariables }>();
    app.use("*", async (context, next) => {
      context.set(
        "viewer",
        await signedInViewer(testApp(), "owner@example.com"),
      );
      await next();
    });
    app.route("/", createJuniorApi({ app: testApp() }));

    const response = await app.request(
      "http://localhost/api/threads/missing/queued-messages",
      {
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      },
    );
    expect(response.status).toBe(404);
  });
});
