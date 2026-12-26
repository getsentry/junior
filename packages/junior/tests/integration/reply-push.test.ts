import { generateKeyPairSync } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import * as z from "zod";
import webPush from "web-push";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATIONS_REGISTRATION_NAME } from "@/chat/notifications/task";
import { juniorThreadEvents } from "@/db/schema";
import { mswServer } from "../msw/server";
import { createEngineFixture } from "../fixtures/engine";
import { useAppContext } from "../fixtures/app-context";
import { usersGetPresenceOk } from "../fixtures/slack/factories/api";
import { createWebPushPhone } from "../fixtures/web-push-phone";
import { queueSlackApiResponse } from "../msw/handlers/slack-api";

const testApp = useAppContext();
const DASHBOARD_URL = "https://junior.example.com";
const APPLE_TOKEN = "ab".repeat(32);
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

describe("Reply pushes", { timeout: 60_000 }, () => {
  const phone = createWebPushPhone();
  let pushes: unknown[];
  let applePushes: unknown[];

  beforeEach(() => {
    const keys = webPush.generateVAPIDKeys();
    vi.stubEnv("JUNIOR_WEB_PUSH_PUBLIC_KEY", keys.publicKey);
    vi.stubEnv("JUNIOR_WEB_PUSH_PRIVATE_KEY", keys.privateKey);
    vi.stubEnv("JUNIOR_WEB_PUSH_SUBJECT", "mailto:junior@example.com");
    const { privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    vi.stubEnv("JUNIOR_APNS_KEY_ID", "KEY1234567");
    vi.stubEnv("JUNIOR_APNS_TEAM_ID", "TEAM123456");
    vi.stubEnv(
      "JUNIOR_APNS_PRIVATE_KEY",
      privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    );
    pushes = [];
    applePushes = [];
    mswServer.use(
      phone.receive((payload) => pushes.push(payload)),
      http.post(
        `https://api.sandbox.push.apple.com/3/device/${APPLE_TOKEN}`,
        async ({ request }) => {
          applePushes.push(await request.json());
          return new HttpResponse(null, { status: 200 });
        },
      ),
    );
  });

  async function subscribed() {
    const fixture = await createEngineFixture({ dashboardUrl: DASHBOARD_URL });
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
      body: JSON.stringify(phone.subscription),
      headers: { "content-type": "application/json" },
    });
    const apple = await fixture.webRequest("/api/notifications/apns-tokens", {
      method: "POST",
      body: JSON.stringify({
        bundleId: "io.sentry.junior",
        environment: "development",
        token: APPLE_TOKEN,
      }),
      headers: { "content-type": "application/json" },
    });
    expect(apple.status).toBe(200);
    return fixture;
  }

  describe("delivery:reply-push-notification", () => {
    it("pushes a dashboard reply to the starter's browser, but not to the iOS app", async () => {
      const fixture = await subscribed();
      fixture.model.reply("The deploy finished.");
      const threadId = await fixture.webMessage({
        text: "check the deploy",
      });
      await fixture.drain();

      const title = (await fixture.threadMetadata(threadId))?.title;
      expect(title).toBeTruthy();
      expect(pushes).toEqual([
        expect.objectContaining({
          body: "The deploy finished.",
          title,
          url: `${DASHBOARD_URL}/conversations/${encodeURIComponent(threadId)}`,
        }),
      ]);
      expect(applePushes).toEqual([]);
    });

    it("pushes a reply stored before replies named their Turn", async () => {
      const fixture = await subscribed();
      fixture.model.reply("The old reply.");
      let threadId = "";
      let legacyReplies = 0;
      fixture.beforePluginTasks(async ({ plugin }) => {
        if (plugin !== NOTIFICATIONS_REGISTRATION_NAME) return;
        const stripped = await testApp()
          .sql.db()
          .update(juniorThreadEvents)
          .set({ turnId: null })
          .where(
            and(
              eq(juniorThreadEvents.threadId, threadId),
              eq(juniorThreadEvents.type, "message"),
              sql`${juniorThreadEvents.payload}->>'role' = 'assistant'`,
            ),
          )
          .returning({ seq: juniorThreadEvents.seq });
        legacyReplies += stripped.length;
      });
      threadId = await fixture.webMessage({ text: "check the old deploy" });
      await fixture.drain();

      expect(legacyReplies).toBe(1);
      expect(pushes).toEqual([
        expect.objectContaining({ body: "The old reply." }),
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
        threadId,
      });
      await fixture.drain();

      const [ask] = pushes;
      expect(pushes).toEqual([
        {
          body: "Ship it?",
          tag: expect.any(String),
          title: "Ship",
          url: expect.stringMatching(/\/inbox\?item=/),
        },
        expect.objectContaining({
          body: "Again.",
          close: [z.object({ tag: z.string() }).parse(ask).tag],
        }),
      ]);
      expect(applePushes).toEqual([
        expect.objectContaining({
          aps: expect.objectContaining({
            alert: { body: "Ship it?", title: "Ship" },
          }),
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

      await later(4 * 60);
      const beforeWait = [...pushes];
      await later(60);
      const afterAway = [...pushes];
      queueSlackApiResponse("users.getPresence", {
        body: usersGetPresenceOk("active"),
      });
      await fixture.mention({ text: "can we ship now", ts: "active" });
      await fixture.drain();
      await later(5 * 60);

      expect(beforeWait).toEqual([]);
      expect(afterAway).toEqual([
        expect.objectContaining({ body: "Ship it?" }),
      ]);
      expect(pushes).toEqual(afterAway);
    });
  });
});
