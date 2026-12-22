import { createECDH, randomBytes, type ECDH } from "node:crypto";
import { createRequire } from "node:module";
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
import { queueSlackApiResponse } from "../msw/handlers/slack-api";

const testApp = useAppContext();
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

const ece = createRequire(createRequire(import.meta.url).resolve("web-push"))(
  "http_ece",
) as {
  decrypt(
    body: Buffer,
    params: { authSecret: Buffer; privateKey: ECDH; version: "aes128gcm" },
  ): Buffer;
};

describe("Reply pushes", { timeout: 60_000 }, () => {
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

      const title = (await fixture.threadMetadata(threadId))?.title;
      expect(title).toBeTruthy();
      expect(pushes).toEqual([
        expect.objectContaining({
          body: "The deploy finished.",
          title,
          url: `${DASHBOARD_URL}/conversations/${encodeURIComponent(threadId)}`,
        }),
      ]);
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
