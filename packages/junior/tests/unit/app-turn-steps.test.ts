import { describe, expect, it } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { JUNIOR_TURN_WAKE_CALLBACK_ROUTE } from "@/deployment";
import { createTestBuild } from "../fixtures/build";
import { createSlackWebhookTestClient } from "../fixtures/slack/webhook-client";
import { createTestApp } from "../fixtures/test-app";

describe("createApp core Turn steps", () => {
  it("starts and serves its routes without building the wake consumer", async () => {
    const { personality } = (await createTestBuild()).systemPrompts;
    let systemPromptReads = 0;
    // Injected fault: the system prompts of the build cannot be read, so the
    // Turn prompt layouts cannot be built.
    const build = await createTestBuild({
      systemPrompts: {
        personality,
        get systemPrompts(): never {
          systemPromptReads += 1;
          throw new Error("The system prompt table is unreadable");
        },
      },
    });
    const { app } = await createTestApp({
      build,
      plugins: defineJuniorPlugins([]),
    });
    const response = await app.fetch(
      createSlackWebhookTestClient({
        signingSecret: "test-signing-secret",
      }).event({ type: "url_verification", challenge: "route-ok" }),
    );

    await expect(response.json()).resolves.toEqual({ challenge: "route-ok" });
    expect(systemPromptReads).toBe(0);

    const wake = await app.fetch(
      new Request(`https://example.test${JUNIOR_TURN_WAKE_CALLBACK_ROUTE}`, {
        method: "POST",
        body: "{}",
      }),
    );

    expect(wake.status).toBe(500);
    expect(systemPromptReads).toBeGreaterThan(0);
  });
});
