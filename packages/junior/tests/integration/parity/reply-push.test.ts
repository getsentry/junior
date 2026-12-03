// The push that a dashboard reply sends to its starter's devices, on both
// Turn engines.
import { createECDH, randomBytes, type ECDH } from "node:crypto";
import { createRequire } from "node:module";
import { http, HttpResponse } from "msw";
import webPush from "web-push";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mswServer } from "../../msw/server";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const DASHBOARD_URL = "https://junior.example.com";
const PUSH_URL = "https://fcm.googleapis.com/fcm/send/phone";

// web-push encrypts with http_ece. The test reads the payload with it.
const ece = createRequire(createRequire(import.meta.url).resolve("web-push"))(
  "http_ece",
) as {
  decrypt(
    body: Buffer,
    params: { authSecret: Buffer; privateKey: ECDH; version: "aes128gcm" },
  ): Buffer;
};

describe.each(ENGINES)("Reply pushes on %s", { timeout: 60_000 }, (engine) => {
  const phone = { auth: randomBytes(16), ecdh: createECDH("prime256v1") };
  phone.ecdh.generateKeys();
  let pushes: unknown[];

  beforeEach(() => {
    const keys = webPush.generateVAPIDKeys();
    vi.stubEnv("JUNIOR_WEB_PUSH_PUBLIC_KEY", keys.publicKey);
    vi.stubEnv("JUNIOR_WEB_PUSH_PRIVATE_KEY", keys.privateKey);
    vi.stubEnv("JUNIOR_WEB_PUSH_SUBJECT", "mailto:junior@example.com");
    pushes = [];
    mswServer.use(
      http.post(PUSH_URL, async ({ request }) => {
        const body = Buffer.from(await request.arrayBuffer());
        const plain = ece.decrypt(body, {
          authSecret: phone.auth,
          privateKey: phone.ecdh,
          version: "aes128gcm",
        });
        pushes.push(JSON.parse(plain.toString("utf8")));
        return new HttpResponse(null, { status: 201 });
      }),
    );
  });

  describe("delivery:reply-push-notification", () => {
    it("pushes a dashboard reply to the starter's phone", async () => {
      const fixture = await createEngineFixture({
        engine,
        dashboardUrl: DASHBOARD_URL,
      });
      // The phone takes pushes at any time.
      await fixture.webRequest("/api/notifications/schedule", {
        method: "PUT",
        body: JSON.stringify({
          days: [],
          end: "18:00",
          followSlack: false,
          start: "09:00",
          workingHoursOnly: false,
        }),
        headers: { "content-type": "application/json" },
      });
      await fixture.webRequest("/api/notifications/subscriptions", {
        method: "POST",
        body: JSON.stringify({
          endpoint: PUSH_URL,
          keys: {
            auth: phone.auth.toString("base64url"),
            p256dh: phone.ecdh.getPublicKey().toString("base64url"),
          },
        }),
        headers: { "content-type": "application/json" },
      });
      fixture.model.reply("The deploy finished.");
      const conversationId = await fixture.webMessage({
        text: "check the deploy",
      });
      await fixture.drain();

      const title = (await fixture.conversationMetadata(conversationId))?.title;
      expect(title).toBeTruthy();
      expect(pushes).toEqual([
        expect.objectContaining({
          body: "The deploy finished.",
          title,
          url: `${DASHBOARD_URL}/conversations/${encodeURIComponent(conversationId)}`,
        }),
      ]);
    });
  });
});
