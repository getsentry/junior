import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { juniorInboxItems, juniorThreads } from "@/db/schema";
import { mswServer } from "../msw/server";
import { heldReply } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";

const testApp = useAppContext();

const START_TOKEN = "ab".repeat(32);
const TOKEN = "cd".repeat(32);
const BUNDLE_ID = "io.sentry.junior";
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
              { label: "Ship", description: "Ship now." },
              { label: "Hold", description: "Wait a day." },
            ],
          },
        ],
      },
    },
  ],
};
const NO_REPLY = { text: "", toolCalls: [{ name: "noReply", arguments: {} }] };

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function request(
  fixture: Fixture,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await fixture.webRequest(path, {
    method,
    ...(body === undefined
      ? undefined
      : {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }),
  });
  expect(response.status).toBe(200);
  return await response.json();
}

async function saveStartToken(fixture: Fixture) {
  await request(fixture, "POST", "/api/notifications/apns-tokens", {
    kind: "apns_live_activity_start",
    bundleId: BUNDLE_ID,
    environment: "development",
    token: START_TOKEN,
  });
}

describe("Live Activities", { timeout: 60_000 }, () => {
  let apple: { body: any; headers: Headers; token: string }[];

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
        "https://api.sandbox.push.apple.com/3/device/:token",
        async ({ params, request: sent }) => {
          apple.push({
            body: await sent.json(),
            headers: sent.headers,
            token: String(params["token"]),
          });
          return new HttpResponse(null, { status: 200 });
        },
      ),
    );
  });

  it("starts a followed Thread's Live Activity by push, and ends it when the work ends or fails", async () => {
    const fixture = await createEngineFixture({});
    fixture.model.reply(
      "The deploy finished.",
      "Still finished.",
      { text: "", error: { status: 400, message: "Bad request" } },
      "Yes.",
    );
    await saveStartToken(fixture);
    const threadId = await fixture.webMessage({ text: "check the deploy" });
    const path = `/api/threads/${encodeURIComponent(threadId)}`;
    expect(await request(fixture, "GET", `${path}/live-activity`)).toEqual({
      enabled: false,
      pinned: false,
    });
    expect(
      await request(fixture, "PUT", `${path}/live-activity`, { enabled: true }),
    ).toEqual({ enabled: true, pinned: false });
    await request(fixture, "POST", `${path}/live-activities`, {
      bundleId: BUNDLE_ID,
      environment: "development",
      token: TOKEN,
    });
    await fixture.drain();

    const title = (await fixture.threadMetadata(threadId))?.title;
    expect(apple.map(({ token, body }) => [token, body.aps.event])).toEqual([
      [START_TOKEN, "start"],
      [TOKEN, "update"],
      [TOKEN, "update"],
      [TOKEN, "end"],
    ]);
    expect(apple[0]!.body.aps).toMatchObject({
      "attributes-type": "ThreadActivityAttributes",
      attributes: { threadId },
      "content-state": { status: "working" },
      alert: { title: "Working", body: "A new thread" },
    });
    expect(apple[3]!.body.aps["content-state"]).toEqual({
      status: "done",
      title,
    });
    expect(apple[0]!.headers.get("apns-push-type")).toBe("liveactivity");
    expect(apple[0]!.headers.get("apns-topic")).toBe(
      `${BUNDLE_ID}.push-type.liveactivity`,
    );

    await fixture.webMessage({ text: "and now?", threadId });
    await fixture.drain();
    expect(
      apple.slice(4).map(({ token, body }) => [token, body.aps.event]),
    ).toEqual([[START_TOKEN, "start"]]);

    await fixture.webMessage({ text: "retry it", threadId });
    await request(fixture, "POST", `${path}/live-activities`, {
      bundleId: BUNDLE_ID,
      environment: "development",
      token: TOKEN,
    });
    await fixture.drain();
    expect(
      apple.slice(5).map(({ token, body }) => [token, body.aps.event]),
    ).toEqual([
      [TOKEN, "update"],
      [TOKEN, "update"],
      [TOKEN, "end"],
    ]);
    expect(apple[7]!.body.aps["content-state"]).toMatchObject({
      status: "failed",
    });

    await request(fixture, "PUT", `${path}/live-activity`, { enabled: false });
    await fixture.webMessage({ text: "once more", threadId });
    await fixture.drain();
    expect(apple).toHaveLength(8);
  });

  it("keeps the Live Activity while Junior waits for an answer, and starts another only when it is gone", async () => {
    const fixture = await createEngineFixture({});
    const answer = heldReply("Shipped.");
    fixture.model.reply(
      ASK,
      NO_REPLY,
      {
        text: "",
        reasoning: "Shipping it now.",
        toolCalls: [
          { name: "reportProgress", arguments: { message: "Shipping" } },
        ],
      },
      answer.step,
      ASK,
      NO_REPLY,
      "Held.",
    );
    await saveStartToken(fixture);
    const threadId = await fixture.webMessage({ text: "can we ship" });
    const path = `/api/threads/${encodeURIComponent(threadId)}`;
    const showLiveActivity = async () =>
      await request(fixture, "POST", `${path}/live-activities`, {
        bundleId: BUNDLE_ID,
        environment: "development",
        token: TOKEN,
      });
    const sent = () =>
      apple
        .splice(0)
        .map(({ token, body }) => [
          token,
          body.aps.event,
          body.aps["content-state"].status,
        ]);
    await request(fixture, "PUT", `${path}/live-activity`, { enabled: true });
    await showLiveActivity();
    await fixture.drain();
    expect(sent()).toEqual([
      [START_TOKEN, "start", "working"],
      [TOKEN, "update", "working"],
      [TOKEN, "update", "working"],
      [TOKEN, "update", "needs_input"],
    ]);
    await fixture.passTimeInStep(20);
    await fixture.drain();
    await fixture.passTimeInStep(20);
    await fixture.drain();
    expect(sent()).toEqual([]);

    fixture.model.decide({ item_0: "answers" });
    await fixture.webMessage({ text: "ship it", threadId });
    await answer.requested;
    await vi.waitFor(async () => {
      await fixture.passTimeInStep(20);
      expect(apple).toHaveLength(2);
    });
    expect(apple[1]!.body.aps["content-state"].reasoning).toBe(
      "Shipping it now.",
    );
    answer.release();
    await fixture.drain();
    expect(sent()).toEqual([
      [TOKEN, "update", "working"],
      [TOKEN, "update", "working"],
      [TOKEN, "end", "done"],
    ]);

    await fixture.webMessage({ text: "and the next one?", threadId });
    await showLiveActivity();
    await fixture.drain();
    expect(sent().at(-1)).toEqual([TOKEN, "update", "needs_input"]);
    mswServer.use(
      http.post(`https://api.sandbox.push.apple.com/3/device/${TOKEN}`, () =>
        HttpResponse.json({ reason: "Unregistered" }, { status: 410 }),
      ),
    );
    fixture.model.decide({ item_0: "answers" });
    await fixture.webMessage({ text: "hold it", threadId });
    await fixture.drain();
    expect(sent()).toEqual([[START_TOKEN, "start", "working"]]);
  });

  it("says that Junior waits on you through other Turns, until you answer or dismiss the question", async () => {
    const fixture = await createEngineFixture({});
    fixture.model.reply(
      ASK,
      NO_REPLY,
      "The docs are ready.",
      "Shipped.",
      ASK,
      NO_REPLY,
    );
    const threadId = await fixture.webMessage({ text: "can we ship" });
    const showLiveActivity = async () =>
      await request(
        fixture,
        "POST",
        `/api/threads/${encodeURIComponent(threadId)}/live-activities`,
        { bundleId: BUNDLE_ID, environment: "development", token: TOKEN },
      );
    const act = async (body: unknown) => {
      const [item] = await testApp()
        .sql.db()
        .select({ id: juniorInboxItems.id })
        .from(juniorInboxItems)
        .where(eq(juniorInboxItems.status, "open"));
      await request(
        fixture,
        "POST",
        `/api/inbox-items/${encodeURIComponent(item!.id)}/actions`,
        body,
      );
      await fixture.drain();
    };
    const last = () => {
      const { event, "content-state": state } = apple.at(-1)!.body.aps;
      return [event, state.status, state.waitingOnYou];
    };
    await showLiveActivity();
    await fixture.drain();
    expect(last()).toEqual(["update", "needs_input", true]);

    fixture.model.decide({ item_0: "unrelated" });
    await fixture.webMessage({ text: "are the docs ready?", threadId });
    await fixture.drain();
    expect(
      await testApp()
        .sql.db()
        .select({ status: juniorThreads.status })
        .from(juniorThreads)
        .where(eq(juniorThreads.threadId, threadId)),
    ).toEqual([{ status: "done" }]);
    expect(last()).toEqual(["update", "needs_input", true]);

    await act({ action: "submit", answer: { values: { q1: ["Ship"] } } });
    expect(last()).toEqual(["end", "done", undefined]);

    await fixture.webMessage({ text: "and the next one?", threadId });
    await showLiveActivity();
    await fixture.drain();
    expect(last()).toEqual(["update", "needs_input", true]);
    await act({ action: "dismiss" });
    expect(last()).toEqual(["end", "needs_input", undefined]);
    expect(apple.at(-1)!.body.aps["dismissal-date"]).toBeLessThan(
      apple.at(-1)!.body.aps.timestamp,
    );
  });

  it("starts Live Activities for pinned Threads and for followed automations, stale after the chosen minutes", async () => {
    const fixture = await createEngineFixture({});
    fixture.model.reply("Done.", "Done again.", "Checked.", "Posted.");
    await fixture.linkSlackUser();
    expect(
      await request(fixture, "GET", "/api/live-activities/settings"),
    ).toEqual({ available: false, pinnedThreads: false, staleMinutes: 60 });
    await saveStartToken(fixture);
    expect(
      await request(fixture, "PUT", "/api/live-activities/settings", {
        pinnedThreads: true,
        staleMinutes: 15,
      }),
    ).toEqual({ available: true, pinnedThreads: true, staleMinutes: 15 });
    const threadId = await fixture.webMessage({ text: "watch this" });
    await fixture.drain();
    expect(apple).toEqual([]);
    const path = `/api/threads/${encodeURIComponent(threadId)}`;
    await request(fixture, "PATCH", `${path}/pin`, { pinned: true });
    expect(await request(fixture, "GET", `${path}/live-activity`)).toEqual({
      enabled: false,
      pinned: true,
    });
    await fixture.webMessage({ text: "again", threadId });
    await fixture.drain();
    expect(apple.map(({ body }) => body.aps.attributes)).toEqual([
      { threadId },
    ]);
    expect(apple[0]!.body.aps["stale-date"]).toBe(
      apple[0]!.body.aps.timestamp + 15 * 60,
    );

    const automationId = await fixture.scheduledRunDue("check the deploy");
    expect(
      await request(
        fixture,
        "PUT",
        `/api/automations/${encodeURIComponent(automationId)}/live-activity`,
        { enabled: true },
      ),
    ).toEqual({ enabled: true });
    await fixture.drain();
    const [runThreadId] = await fixture.automationRunThreads(automationId);
    expect(apple[1]!.body.aps["content-state"].title).toBe("check the deploy");
    expect(apple.slice(1).map(({ body }) => body.aps.attributes)).toEqual([
      { threadId: runThreadId },
    ]);
  });

  it("pushes new reasoning while the Thread works, once and at low priority", async () => {
    const fixture = await createEngineFixture({});
    const answer = heldReply("The deploy finished.");
    fixture.model.reply(
      {
        text: "",
        reasoning:
          "**Checking the deploy**\n\nThe canary soak may have failed.",
        toolCalls: [
          { name: "reportProgress", arguments: { message: "Checking" } },
        ],
      },
      answer.step,
    );
    const threadId = await fixture.webMessage({ text: "check the deploy" });
    await request(
      fixture,
      "POST",
      `/api/threads/${encodeURIComponent(threadId)}/live-activities`,
      { bundleId: BUNDLE_ID, environment: "development", token: TOKEN },
    );
    await answer.requested;
    apple.length = 0;

    await fixture.passTimeInStep(20);
    await vi.waitFor(() => expect(apple).toHaveLength(1));
    expect((await fixture.threadMetadata(threadId))?.title).toBeUndefined();
    expect(apple[0]!.body.aps["content-state"].title).toBe("check the deploy");
    answer.release();
    await fixture.drain();
    expect(
      apple.map(({ body, headers }) => [
        body.aps.event,
        headers.get("apns-priority"),
        body.aps["content-state"].reasoning,
      ]),
    ).toEqual([
      ["update", "5", "Checking the deploy The canary soak may have failed."],
      ["end", "10", undefined],
    ]);
  });
});
