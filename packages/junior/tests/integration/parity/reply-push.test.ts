// The pushes that a dashboard reply and a new ask send to a person's devices,
// on both Turn engines.
import { createECDH, randomBytes, type ECDH } from "node:crypto";
import { createRequire } from "node:module";
import { http, HttpResponse } from "msw";
import * as z from "zod";
import webPush from "web-push";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mswServer } from "../../msw/server";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { usersGetPresenceOk } from "../../fixtures/slack/factories/api";
import { queueSlackApiResponse } from "../../msw/handlers/slack-api";

const DASHBOARD_URL = "https://junior.example.com";
const PUSH_URL = "https://fcm.googleapis.com/fcm/send/phone";
const ASK = {
  text: "",
  toolCalls: [
    {
      name: "askUserQuestion",
      arguments: {
        questions: [
          {
            question: "Ship it?",
            header: "Ship",
            options: [
              { label: "Ship (Recommended)", description: "Ship now." },
              { label: "Hold", description: "Wait a day." },
            ],
          },
        ],
      },
    },
  ],
};
const NO_REPLY = { text: "", toolCalls: [{ name: "noReply", arguments: {} }] };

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

  /** A fixture whose viewer's phone takes pushes at any time. */
  async function subscribed() {
    const fixture = await createEngineFixture({
      engine,
      dashboardUrl: DASHBOARD_URL,
    });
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
    return fixture;
  }

  describe("delivery:reply-push-notification", () => {
    it("pushes a dashboard reply to the starter's phone", async () => {
      const fixture = await subscribed();
      fixture.model.reply("The deploy finished.");
      const threadId = await fixture.webMessage({
        text: "check the deploy",
      });
      await fixture.drain();

      const title = (await fixture.conversationMetadata(threadId))?.title;
      expect(title).toBeTruthy();
      expect(pushes).toEqual([
        expect.objectContaining({
          body: "The deploy finished.",
          title,
          url: `${DASHBOARD_URL}/conversations/${encodeURIComponent(threadId)}`,
        }),
      ]);
    });
  });

  describe("product-features:inbox-push-new-ask-once", () => {
    it("pushes a new ask once to its assignee, and clears it once answered", async () => {
      const fixture = await subscribed();
      fixture.model.reply(ASK, NO_REPLY, "Again.");
      const threadId = await fixture.webMessage({ text: "can we ship" });
      await fixture.drain();
      await fixture.webMessage({
        text: "still there?",
        conversationId: threadId,
      });
      await fixture.drain();

      // The person's typed reply answered the ask, so the next push clears
      // the ask's push.
      const [ask] = pushes;
      expect(pushes).toEqual([
        {
          body: "",
          tag: expect.any(String),
          title: "Ship it?",
          url: expect.stringMatching(/\/inbox\?item=/),
        },
        expect.objectContaining({
          body: "Again.",
          close: [z.object({ tag: z.string() }).parse(ask).tag],
        }),
      ]);
    });
  });

  describe("product-features:inbox-push-waits-for-slack", () => {
    it("pushes a Slack card's ask only to an assignee still away in Slack 5 minutes later", async () => {
      const fixture = await subscribed();
      await fixture.linkSlackUser();
      const later = async (seconds: number) => {
        await fixture.advanceTime(seconds);
        await fixture.heartbeat();
        await fixture.drain();
      };
      fixture.model.reply(ASK, NO_REPLY, ASK, NO_REPLY);
      await fixture.mention({ text: "can we ship", ts: "away" });
      await fixture.drain();

      // The card posts at once, and the push waits for an answer in Slack.
      await later(4 * 60);
      const beforeWait = [...pushes];
      // The assignee is away in Slack, so the card did not reach them.
      await later(60);
      const afterAway = [...pushes];
      // Active in Slack, Slack's own notification reached them.
      queueSlackApiResponse("users.getPresence", {
        body: usersGetPresenceOk("active"),
      });
      await fixture.mention({ text: "can we ship now", ts: "active" });
      await fixture.drain();
      await later(5 * 60);

      expect(beforeWait).toEqual([]);
      expect(afterAway).toEqual([
        expect.objectContaining({ title: "Ship it?" }),
      ]);
      expect(pushes).toEqual(afterAway);
    });
  });
});
