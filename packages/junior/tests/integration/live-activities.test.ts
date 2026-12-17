import { generateKeyPairSync } from "node:crypto";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mswServer } from "../msw/server";
import { createEngineFixture } from "../fixtures/engine";

const TOKEN = "cd".repeat(32);

describe("Live Activities", { timeout: 60_000 }, () => {
  let apple: { body: any; headers: Headers }[];

  beforeEach(() => {
    const { privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    vi.stubEnv("JUNIOR_APNS_KEY_ID", "KEY1234567");
    vi.stubEnv("JUNIOR_APNS_TEAM_ID", "TEAM123456");
    vi.stubEnv(
      "JUNIOR_APNS_PRIVATE_KEY",
      privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    );
    apple = [];
    mswServer.use(
      http.post(
        `https://api.sandbox.push.apple.com/3/device/${TOKEN}`,
        async ({ request }) => {
          apple.push({ body: await request.json(), headers: request.headers });
          return new HttpResponse(null, { status: 200 });
        },
      ),
    );
  });

  it("ends a Thread's Live Activity when its work ends", async () => {
    const fixture = await createEngineFixture({ engine: "core" });
    fixture.model.reply("The deploy finished.", "Still finished.");
    const threadId = await fixture.webMessage({ text: "check the deploy" });
    const started = await fixture.webRequest(
      `/api/threads/${encodeURIComponent(threadId)}/live-activities`,
      {
        method: "POST",
        body: JSON.stringify({
          bundleId: "io.sentry.junior",
          environment: "development",
          token: TOKEN,
        }),
        headers: { "content-type": "application/json" },
      },
    );
    expect(started.status).toBe(200);
    await fixture.drain();

    const title = (await fixture.threadMetadata(threadId))?.title;
    expect(apple).toEqual([
      {
        body: {
          aps: {
            "content-state": { status: "done", title },
            event: "end",
            timestamp: expect.any(Number),
          },
        },
        headers: expect.any(Headers),
      },
    ]);
    expect(apple[0]!.headers.get("apns-push-type")).toBe("liveactivity");
    expect(apple[0]!.headers.get("apns-topic")).toBe(
      "io.sentry.junior.push-type.liveactivity",
    );

    await fixture.webMessage({ text: "and now?", threadId });
    await fixture.drain();
    expect(apple).toHaveLength(1);
  });
});
