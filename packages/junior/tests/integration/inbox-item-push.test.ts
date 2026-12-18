import type { AppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import {
  createECDH,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  type ECDH,
} from "node:crypto";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { createRequire } from "node:module";
import {
  createWebSource,
  type Identity,
  type User,
} from "@sentry/junior-plugin-api";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { jwtVerify } from "jose";
import { http, HttpResponse } from "msw";
import webPush from "web-push";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi } from "@/api";
import { defineJuniorPlugins } from "@/app";
import type { JuniorApiEnv } from "@/api/route";
import { createSlackActor } from "@/chat/actor";
import { runHeartbeat } from "@/chat/agent-dispatch/heartbeat";
import { createIdentityDispatcher } from "@/chat/agent-dispatch/identity";
import { createEventAppPublisher } from "@/chat/events/app-publisher";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { actOnInboxItem } from "@/inbox/actions";
import { upsertReplyNotice } from "@/inbox/reply-notice";
import { getInboxItem } from "@/inbox/store";
import { createAskUserQuestionTool } from "@/inbox/tools/ask-user-question";
import { ask } from "../fixtures/questions";
import { createUpdateInboxItemTool } from "@/inbox/tools/update";
import {
  listPushTokens,
  saveNotificationSchedule,
  savePushToken,
} from "@/chat/notifications/store";
import { syncInboxItemPush } from "@/chat/notifications/inbox-item-push";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { createUpdateTodosTool } from "@/chat/todos/tools/update";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorInboxItemDeliveries,
  juniorInboxItems,
} from "@/db/schema";
import { patchConfig, useConfig } from "../fixtures/config";
import { createThreadFixture } from "../fixtures/thread";
import { useGitHubEvents } from "../fixtures/event-automations";
import { usersGetPresenceOk } from "../fixtures/slack/factories/api";
import {
  addEveryoneItem,
  addPullRequestItem,
  api,
  thread,
  OTHER_PULL_REQUEST,
  PULL_REQUEST,
  ROOT,
  user,
} from "../fixtures/snoozes";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
} from "../msw/handlers/slack-api";
import { mswServer } from "../msw/server";
import {
  ownedPluginInboxItems,
  TEST_PLUGIN_INBOX_OWNER,
} from "../fixtures/plugin-inbox-owners";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

const testApp = useAppContext();

const ece = createRequire(createRequire(import.meta.url).resolve("web-push"))(
  "http_ece",
) as {
  decrypt(
    body: Buffer,
    params: { authSecret: Buffer; privateKey: ECDH; version: "aes128gcm" },
  ): Buffer;
};

const PUSH_URL = "https://fcm.googleapis.com/fcm/send/phone";
const services = (app: AppContext) => createSlackInboxItemToolServices(app);
const heartbeat = (context: AppContext) =>
  runHeartbeat({
    app: context,
    sendPluginTask: createVercelPluginTaskSender(context),
    dispatchForIdentity: createIdentityDispatcher(context),
    events: createEventAppPublisher(context),
    nowMs: Date.now(),
    showInboxItem: services(context).show,
  });

async function execute(tool: any, input: unknown): Promise<any> {
  return await tool.execute(tool.prepareArguments(input), {} as any);
}

const phone = (() => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { auth: randomBytes(16), ecdh };
})();

async function person(app: AppContext, email: string): Promise<User> {
  const user = await resolveViewerUserFromSql(app, app.sql.db(), email);
  if (!user) throw new Error(`no user for ${email}`);
  return user;
}

async function anaWithPhone(app: AppContext): Promise<User> {
  const ana = await person(app, "ana@example.com");
  await addPhone(app, ana);
  return ana;
}

async function addPhone(app: AppContext, ana: User): Promise<void> {
  await savePushToken(
    app.sql.db(),
    ana.id,
    {
      kind: "web",
      endpoint: PUSH_URL,
      keys: {
        auth: phone.auth.toString("base64url"),
        p256dh: phone.ecdh.getPublicKey().toString("base64url"),
      },
    },
    Date.now(),
  );
  await saveNotificationSchedule(
    app.sql.db(),
    ana.id,
    {
      days: [],
      end: "18:00",
      followSlack: false,
      start: "09:00",
      workingHoursOnly: false,
    },
    Date.now(),
  );
}

async function turnTools(
  ctx: AppContext,
  ana: User,
  where: "dashboard" | "slack" = "dashboard",
  threadTs = "1.000001",
) {
  const threadId =
    where === "slack" ? `slack:C1:${threadTs}` : `local:web:${randomUUID()}`;
  await ctx.stores.threads.recordActivity({
    actor: { email: "ana@example.com" },
    threadId,
    destination:
      where === "slack"
        ? {
            channelId: "C1",
            platform: "slack",
            teamId: "T123",
            threadTs,
          }
        : { platform: "local", threadId },
    nowMs: Date.now(),
    source: where === "slack" ? "slack" : "web",
    visibility: "public",
  });
  const context = {
    app: ctx,
    threadId,
    resolveActorIdentity: async () => ({
      identity: { id: `identity:${ana.id}` } as Identity,
      user: ana,
    }),
    source:
      where === "slack"
        ? ({ kind: "slack" } as any)
        : createWebSource(threadId, "public"),
    turnId: "turn-1",
  };
  return {
    add: createAskUserQuestionTool(context, services(ctx)),
    threadId,
    update: createUpdateInboxItemTool(context, services(ctx)),
  };
}

async function setDelivery(
  ctx: AppContext,
  ana: User,
  threadId: string,
  paused: boolean,
): Promise<number> {
  await ctx.sql
    .db()
    .insert(juniorThreadParticipants)
    .values({
      lastMessageAt: new Date(),
      rootThreadId: threadId,
      userId: ana.id,
    })
    .onConflictDoNothing();
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", ana);
    await next();
  });
  app.route("/", createJuniorApi({ app: ctx }));
  const response = await app.request(
    `http://localhost/api/threads/${encodeURIComponent(threadId)}`,
    {
      body: JSON.stringify({ deliveryPaused: paused }),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    },
  );
  return response.status;
}

const ASK = {
  questions: [
    {
      question: "Approve the **deploy** of `api`?",
      header: "Decision",
      options: [
        { label: "Approve", description: "Deploy it now." },
        { label: "Reject", description: "Stop the deploy." },
      ],
    },
    {
      question: "Which regions get it first?",
      header: "Regions",
      multiSelect: true,
      options: [
        { label: "us", description: "Most traffic." },
        { label: "eu", description: "Least traffic." },
      ],
    },
  ],
};

describe("inbox item push", () => {
  let webPushConfig: { privateKey: string; publicKey: string; subject: string };
  let pushes: Record<string, unknown>[];

  let appContext: AppContext;
  beforeEach(async () => {
    const keys = webPush.generateVAPIDKeys();
    webPushConfig = {
      privateKey: keys.privateKey,
      publicKey: keys.publicKey,
      subject: "mailto:junior@example.com",
    };
    appContext = useConfig(testApp(), { webPush: webPushConfig });
    appContext = patchConfig(appContext, {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    await appContext.state.connect();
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

  afterEach(async () => {
    vi.useRealTimers();
  });

  it("pushes a new ask to its assignee once, and closes it with the next push", async () => {
    const ana = await anaWithPhone(appContext);
    const tools = await turnTools(appContext, ana);

    const added = await execute(tools.add, ASK);
    expect(pushes).toEqual([
      {
        body: "Approve the deploy of api? Which regions get it first?",
        tag: added.item.id,
        title: "Decision · Regions",
        url: `https://junior.example.com/inbox?item=${added.item.id}`,
      },
    ]);

    await execute(tools.update, {
      id: added.item.id,
      questions: ask("Approve the deploy now?"),
    });
    expect(pushes).toHaveLength(1);
    const single = await execute(tools.add, {
      questions: ask("Roll back the deploy?"),
    });
    expect(pushes[1]).toMatchObject({
      body: "",
      tag: single.item.id,
      title: "Roll back the deploy?",
    });
    const long = `Roll back the deploy? ${"It failed its canary checks. ".repeat(10)}`;
    const longAsk = await execute(tools.add, {
      questions: ask(long.trim()),
    });
    expect(pushes[2]).toMatchObject({
      body: "",
      tag: longAsk.item.id,
      title: expect.stringMatching(/…$/),
    });

    await execute(tools.update, {
      id: added.item.id,
      status: "dismissed",
      reason: "Deploy rolled back",
    });
    expect(pushes).toHaveLength(3);
    await appContext.sql
      .db()
      .update(juniorInboxItemDeliveries)
      .set({ status: "sent" })
      .where(eq(juniorInboxItemDeliveries.itemId, added.item.id));
    await syncInboxItemPush(appContext, added.item.id);
    const next = await execute(tools.add, ASK);
    expect(pushes[3]).toMatchObject({
      close: [added.item.id],
      tag: next.item.id,
    });
  });

  it("saves Apple push tokens only for the app's bundle IDs", async () => {
    const { privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const apnsApp = patchConfig(appContext, {
      apns: {
        keyId: "KEY1234567",
        privateKey: privateKey.export({
          format: "pem",
          type: "pkcs8",
        }) as string,
        teamId: "TEAM123456",
      },
    });
    const ana = await person(apnsApp, "ana@example.com");
    const api = new Hono<JuniorApiEnv>();
    api.use("*", async (context, next) => {
      context.set("viewer", ana);
      await next();
    });
    api.route("/", createJuniorApi({ app: apnsApp }));
    const token = "ab".repeat(32);
    const request = (method: string, body: Record<string, string>) =>
      api.request("http://localhost/api/notifications/apns-tokens", {
        body: JSON.stringify({ token, ...body }),
        headers: { "content-type": "application/json" },
        method,
      });
    const save = (body: Record<string, string>) =>
      request("POST", { environment: "development", ...body });
    expect((await save({ bundleId: "com.example.other" })).status).toBe(400);
    expect((await save({ bundleId: "io.sentry.junior" })).status).toBe(200);
    expect(
      (
        await save({
          bundleId: "io.sentry.junior.widgets",
          kind: "apns_widget",
        })
      ).status,
    ).toBe(200);
    const kinds = async () =>
      (await listPushTokens(apnsApp.sql.db(), ana.id, ["apns", "apns_widget"]))
        .map((stored) => stored.kind)
        .sort();
    expect(await kinds()).toEqual(["apns", "apns_widget"]);

    expect((await request("DELETE", { kind: "apns" })).status).toBe(200);
    expect(await kinds()).toEqual(["apns_widget"]);
  });

  it("pushes a button ask to an Apple device with its choices, reloads its widgets, and forgets devices that APNs no longer knows", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const apnsApp = patchConfig(appContext, {
      apns: {
        keyId: "KEY1234567",
        privateKey: privateKey.export({
          format: "pem",
          type: "pkcs8",
        }) as string,
        teamId: "TEAM123456",
      },
    });
    const ana = await anaWithPhone(apnsApp);
    const api = new Hono<JuniorApiEnv>();
    api.use("*", async (context, next) => {
      context.set("viewer", ana);
      await next();
    });
    api.route("/", createJuniorApi({ app: apnsApp }));
    const token = "ab".repeat(32);
    const widgetToken = "cd".repeat(32);
    const register = (body: Record<string, string>) =>
      api.request("http://localhost/api/notifications/apns-tokens", {
        body: JSON.stringify({ environment: "development", token, ...body }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
    const saved = await register({ bundleId: "io.sentry.junior" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ deviceCount: 2 });
    const widget = await register({
      bundleId: "io.sentry.junior",
      kind: "apns_widget",
      token: widgetToken,
    });
    expect(await widget.json()).toMatchObject({ deviceCount: 2 });

    const apple: { body: any; headers: Headers }[] = [];
    const widgets: { body: any; headers: Headers }[] = [];
    let status = 200;
    const appleDevice = (address: string, sent: typeof apple) =>
      http.post(
        `https://api.sandbox.push.apple.com/3/device/${address}`,
        async ({ request }) => {
          sent.push({ body: await request.json(), headers: request.headers });
          return status === 200
            ? new HttpResponse(null, { status })
            : HttpResponse.json({ reason: "Unregistered" }, { status });
        },
      );
    mswServer.use(appleDevice(token, apple), appleDevice(widgetToken, widgets));

    const tools = await turnTools(apnsApp, ana);
    const single = await execute(tools.add, {
      questions: ask("Roll back the deploy?"),
    });
    expect(pushes.at(-1)).not.toHaveProperty("question");
    expect(apple).toHaveLength(1);
    expect(apple[0]!.body).toEqual({
      aps: {
        alert: { body: "", title: "Roll back the deploy?" },
        "mutable-content": 1,
        sound: "default",
      },
      question: { fieldId: expect.any(String), options: ["Yes", "No"] },
      tag: single.item.id,
      url: `https://junior.example.com/inbox?item=${single.item.id}`,
    });
    const headers = apple[0]!.headers;
    expect(headers.get("apns-topic")).toBe("io.sentry.junior");
    expect(headers.get("apns-push-type")).toBe("alert");
    expect(headers.get("apns-collapse-id")).toBe(single.item.id);
    const jwt = headers.get("authorization")!.replace(/^bearer /, "");
    const verified = await jwtVerify(jwt, publicKey, { issuer: "TEAM123456" });
    expect(verified.protectedHeader).toMatchObject({
      alg: "ES256",
      kid: "KEY1234567",
    });
    expect(widgets).toHaveLength(1);
    expect(widgets[0]!.body).toEqual({ aps: { "content-changed": true } });
    expect(widgets[0]!.headers.get("apns-topic")).toBe(
      "io.sentry.junior.push-type.widgets",
    );
    expect(widgets[0]!.headers.get("apns-push-type")).toBe("widgets");

    await execute(tools.add, ASK);
    expect(apple[1]!.body).not.toHaveProperty("question");
    expect(apple[1]!.headers.get("authorization")).toBe(
      headers.get("authorization"),
    );

    await execute(tools.update, {
      id: single.item.id,
      status: "dismissed",
      reason: "Rolled back",
    });
    expect(widgets).toHaveLength(3);

    status = 410;
    await execute(tools.add, { questions: ask("Ship it?") });
    expect(apple).toHaveLength(3);
    expect(widgets).toHaveLength(4);
    const settings = await api.request("http://localhost/api/notifications");
    expect(await settings.json()).toMatchObject({ deviceCount: 1 });
    expect(
      await listPushTokens(apnsApp.sql.db(), ana.id, ["apns_widget"]),
    ).toEqual([]);
  });

  it("pushes a plugin item again on the same item when its ask changes", async () => {
    const { context: configured } = await createTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          inboxSubjects: [
            {
              ask: { label: "Review requested" },
              kind: "change",
              label: "Change",
              owner: TEST_PLUGIN_INBOX_OWNER,
            },
          ],
          manifest: {
            description: "Review test plugin",
            displayName: "Reviews",
            name: "reviews",
          },
        }),
      ]),
    });
    const patched = useConfig(configured, {
      webPush: webPushConfig,
      dashboard: { baseURL: "https://junior.example.com" },
    });
    const ana = await anaWithPhone(patched);
    const identityId = await resolveActorIdentityId(
      patched,
      patched.sql,
      createSlackActor("T123", "U0ANA", { email: "ana@example.com" }),
    );
    const { threadId } = await turnTools(patched, ana);
    const items = ownedPluginInboxItems(patched, {
      threadId,
      plugin: "reviews",
      show: (itemId) => syncInboxItemPush(patched, itemId),
    });
    const review = {
      askedIdentityIds: [identityId!],
      assigneeIdentityIds: [identityId!],
      body: "GitHub asks you to review #946.",
      subject: { id: "1001", kind: "change" },
      waitsOnAssignees: true,
    };

    await items.upsert(review);
    const [item] = await patched.sql
      .db()
      .select({ id: juniorInboxItems.id })
      .from(juniorInboxItems);
    expect(pushes).toEqual([expect.objectContaining({ tag: item!.id })]);
    await items.upsert({
      ...review,
      askedIdentityIds: [],
      body: "The review still waits.",
    });
    expect(pushes).toHaveLength(1);
    await items.upsert({
      ...review,
      body: "#946 is approved. Merge it.",
    });
    expect(pushes).toEqual([
      expect.objectContaining({ tag: item!.id }),
      expect.objectContaining({
        body: "#946 is approved. Merge it.",
        tag: item!.id,
        title: "Review requested · Change",
      }),
    ]);
    expect(
      await patched.sql
        .db()
        .select({ id: juniorInboxItems.id })
        .from(juniorInboxItems),
    ).toEqual([item]);

    await patched.sql.db().insert(juniorInboxItemDeliveries).values({
      channel: "push",
      createdAt: new Date(),
      event: "wake",
      itemId: item!.id,
      status: "sent",
      updatedAt: new Date(),
      userId: ana.id,
    });

    const ben = await person(patched, "ben@example.com");
    await patched.sql.db().insert(juniorThreadParticipants).values({
      lastMessageAt: new Date(),
      rootThreadId: threadId,
      userId: ben.id,
    });
    const benIdentityId = await resolveActorIdentityId(
      patched,
      patched.sql,
      createSlackActor("T123", "U0BEN", { email: "ben@example.com" }),
    );
    await items.upsert({
      ...review,
      askedIdentityIds: [benIdentityId!],
      assigneeIdentityIds: [benIdentityId!],
    });
    expect(pushes).toHaveLength(2);
    await items.upsert({
      ...review,
      assigneeIdentityIds: [identityId!, benIdentityId!],
    });
    expect(pushes.at(-1)).toEqual(
      expect.objectContaining({
        tag: item!.id,
        title: "Review requested · Change",
      }),
    );
    expect(pushes.at(-1)).not.toHaveProperty("close");
  });

  it("pushes a To-do for a person to each new assignee once, and closes it when it moves on", async () => {
    const ana = await anaWithPhone(appContext);
    await user(appContext, "bob@example.com");
    await thread(appContext, ROOT, "public");
    const tool = createUpdateTodosTool(
      appContext,
      { threadId: ROOT },
      services(appContext).findMentionedUserId,
    );
    const updateTodos = async (input: unknown) => await execute(tool, input);

    const {
      todos: [todo],
    } = await updateTodos({
      add: [
        { title: "Confirm the rollback window", assignee: "bob@example.com" },
      ],
    });
    expect(pushes).toEqual([]);
    await updateTodos({
      update: [
        {
          id: todo.id,
          assignee: "ana@example.com",
          notes: "Check the **deploy** calendar.",
        },
      ],
    });
    const itemId = pushes[0]?.["tag"] as string;
    expect(pushes).toEqual([
      {
        body: "Check the deploy calendar.",
        tag: itemId,
        title: "Confirm the rollback window",
        url: `https://junior.example.com/inbox?item=${itemId}`,
      },
    ]);
    await updateTodos({
      update: [{ id: todo.id, title: "Confirm the rollback week" }],
    });
    expect(pushes).toHaveLength(1);

    await updateTodos({
      update: [{ id: todo.id, assignee: "bob@example.com" }],
    });
    expect(pushes).toHaveLength(1);
    const next = await execute((await turnTools(appContext, ana)).add, ASK);
    expect(pushes[1]).toMatchObject({ close: [itemId], tag: next.item.id });

    await updateTodos({
      update: [{ id: todo.id, assignee: "ana@example.com" }],
    });
    expect(pushes[2]).toEqual({
      body: "Check the deploy calendar.",
      tag: itemId,
      title: "Confirm the rollback week",
      url: `https://junior.example.com/inbox?item=${itemId}`,
    });
    await execute((await turnTools(appContext, ana)).add, {
      ...ASK,
    });
    expect(pushes[3]?.["close"]).toBeUndefined();
  });

  it("pushes an item that Slack shows only to an assignee who is away in Slack 5 minutes later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const ana = await anaWithPhone(appContext);
    await resolveActorIdentityId(
      appContext,
      appContext.sql,
      createSlackActor("T123", "U0ANA", { email: "ana@example.com" }),
    );
    const tools = await turnTools(appContext, ana, "slack");
    const later = async (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
      await heartbeat(appContext);
    };
    const webPushes = async (itemId: string) =>
      await appContext.sql
        .db()
        .select({
          skipReason: juniorInboxItemDeliveries.skipReason,
          status: juniorInboxItemDeliveries.status,
        })
        .from(juniorInboxItemDeliveries)
        .where(
          and(
            eq(juniorInboxItemDeliveries.itemId, itemId),
            eq(juniorInboxItemDeliveries.channel, "push"),
          ),
        );

    const away = await execute(tools.add, ASK);
    expect(getCapturedSlackApiCalls("chat.postMessage")).toHaveLength(1);
    await later(4 * 60_000);
    expect(pushes).toEqual([]);
    expect(getCapturedSlackApiCalls("users.getPresence")).toEqual([]);

    await later(60_000);
    expect(getCapturedSlackApiCalls("users.getPresence")).toEqual([
      expect.objectContaining({ params: { user: "U0ANA" } }),
    ]);
    expect(pushes).toEqual([
      expect.objectContaining({
        tag: away.item.id,
        title: "Decision · Regions",
      }),
    ]);
    await later(5 * 60_000);
    expect(pushes).toHaveLength(1);

    const active = await execute(tools.add, {
      ...ASK,
    });
    queueSlackApiResponse("users.getPresence", {
      body: usersGetPresenceOk("active"),
    });
    await later(5 * 60_000);
    expect(pushes).toHaveLength(1);
    expect(await webPushes(active.item.id)).toEqual([
      { skipReason: "slack_active", status: "skipped" },
    ]);

    const dismissed = await execute(tools.add, {
      ...ASK,
    });
    await actOnInboxItem(appContext, {
      action: "dismiss",
      delivery: { show: services(appContext).show },
      id: dismissed.item.id,
      user: ana,
    });
    await later(5 * 60_000);
    expect(pushes).toHaveLength(1);
    expect(getCapturedSlackApiCalls("users.getPresence")).toHaveLength(2);
    expect(await webPushes(dismissed.item.id)).toEqual([]);
  });
  it("pushes an item that Slack shows at once when its Conversation detaches from or attaches to Slack", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const ana = await anaWithPhone(appContext);
    const first = await turnTools(appContext, ana, "slack");
    const second = await turnTools(appContext, ana, "slack", "2.000001");

    const detached = await execute(first.add, ASK);
    expect(pushes).toEqual([]);
    expect(await setDelivery(appContext, ana, first.threadId, true)).toBe(200);
    expect(pushes).toEqual([
      expect.objectContaining({ tag: detached.item.id }),
    ]);

    const attached = await execute(second.add, ASK);
    await execute(second.update, {
      id: attached.item.id,
      thread_ids: [first.threadId],
    });
    expect(getCapturedSlackApiCalls("chat.postMessage")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ thread_ts: "1.000001" }),
      }),
      expect.anything(),
      expect.objectContaining({
        params: expect.objectContaining({ thread_ts: "2.000001" }),
      }),
    ]);
    expect(pushes).toHaveLength(1);
    expect(await setDelivery(appContext, ana, first.threadId, false)).toBe(200);
    expect(pushes).toEqual([
      expect.objectContaining({ tag: detached.item.id }),
      expect.objectContaining({ tag: attached.item.id }),
    ]);

    vi.setSystemTime(Date.now() + 5 * 60_000);
    await heartbeat(appContext);
    expect(pushes).toHaveLength(2);
    expect(getCapturedSlackApiCalls("users.getPresence")).toEqual([]);
  });

  it("pushes each wake of a snooze from a time or an Event, once", async () => {
    const configured = await useGitHubEvents();
    const patched = useConfig(configured, { webPush: webPushConfig });
    const appContext2 = patchConfig(patched, {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    await createThreadFixture(appContext2);
    const ana = await user(appContext2, "ana@example.com");
    await addPhone(appContext2, ana);
    await thread(appContext2, ROOT, "public");
    const asAna = api(appContext2, ana);
    const publisher = createEventAppPublisher(appContext2);
    const heartbeat = (nowMs: number) =>
      runHeartbeat({
        app: appContext2,
        sendPluginTask: createVercelPluginTaskSender(appContext2),
        dispatchForIdentity: createIdentityDispatcher(appContext2),
        events: publisher,
        nowMs,
      });
    const merged = {
      eventKey: `pull_request.merged:${PULL_REQUEST.identifier}`,
      eventType: "pull_request.merged",
      identifier: PULL_REQUEST.identifier,
      namespace: "github",
      occurredAtMs: Date.now(),
      trustedSummary: "Pull request merged.",
    };
    const wakePush = (id: string) => ({
      body: "",
      tag: id,
      title: "Review acme entry",
      url: `https://junior.example.com/inbox?item=${id}`,
    });
    const wakeDelivery = async (id: string) =>
      (
        await appContext2.sql
          .db()
          .select({
            skipReason: juniorInboxItemDeliveries.skipReason,
            status: juniorInboxItemDeliveries.status,
          })
          .from(juniorInboxItemDeliveries)
          .where(
            and(
              eq(juniorInboxItemDeliveries.itemId, id),
              eq(juniorInboxItemDeliveries.event, "wake"),
            ),
          )
      )[0];

    const acme = await addPullRequestItem(
      appContext2,
      ROOT,
      [ana],
      "Review acme entry",
    );
    const row = { threadId: ROOT, inboxItemId: acme };
    const wakeAtMs = Date.now() + 60_000;
    expect((await asAna.snooze(row, wakeAtMs)).status).toBe(201);
    await heartbeat(wakeAtMs);
    await heartbeat(wakeAtMs + 1);
    expect(pushes).toEqual([wakePush(acme)]);
    expect(await wakeDelivery(acme)).toEqual({
      skipReason: null,
      status: "sent",
    });

    expect(
      (
        await asAna.snoozeOn(row, [
          { eventType: "pull_request.merged", outcome: "wake" },
        ])
      ).status,
    ).toBe(201);
    await publisher.publish(merged);
    await publisher.publish(merged);
    expect(pushes).toEqual([wakePush(acme), wakePush(acme)]);

    const tools = await turnTools(appContext2, ana);
    await appContext2.sql
      .db()
      .update(juniorThreads)
      .set({ title: "Deploy api" })
      .where(eq(juniorThreads.threadId, tools.threadId));
    const notice = await upsertReplyNotice(testApp(), appContext2.sql.db(), {
      body: "The deploy finished.",
      threadId: tools.threadId,
      nowMs: Date.now(),
      starterUserId: ana.id,
      turnId: "turn-1",
    });
    expect(
      (
        await asAna.snooze(
          { threadId: tools.threadId, inboxItemId: notice },
          wakeAtMs + 30_000,
        )
      ).status,
    ).toBe(201);
    await heartbeat(wakeAtMs + 30_000);
    expect(pushes[2]).toEqual({
      body: "The deploy finished.",
      tag: notice,
      title: "Deploy api",
      url: `https://junior.example.com/conversations/${encodeURIComponent(tools.threadId)}`,
    });

    expect((await asAna.snooze(row, wakeAtMs + 60_000)).status).toBe(201);
    expect((await asAna.unsnooze(row)).status).toBe(204);
    await heartbeat(wakeAtMs + 60_000);
    const globex = await addPullRequestItem(
      appContext2,
      ROOT,
      [ana],
      "Review globex entry",
      OTHER_PULL_REQUEST.url,
    );
    expect(
      (
        await asAna.snoozeOn({ threadId: ROOT, inboxItemId: globex }, [
          { eventType: "pull_request.merged", outcome: "resolve" },
        ])
      ).status,
    ).toBe(201);
    await publisher.publish({
      ...merged,
      eventKey: `pull_request.merged:${OTHER_PULL_REQUEST.identifier}`,
      identifier: OTHER_PULL_REQUEST.identifier,
    });
    expect((await getInboxItem(appContext2.sql.db(), globex))?.status).toBe(
      "dismissed",
    );
    const everyone = await addEveryoneItem(
      appContext2,
      ROOT,
      "Review initech entry",
    );
    expect(
      (
        await asAna.snooze(
          { threadId: ROOT, inboxItemId: everyone },
          wakeAtMs + 120_000,
        )
      ).status,
    ).toBe(201);
    await heartbeat(wakeAtMs + 120_000);
    expect(pushes).toHaveLength(3);

    const hooli = await addPullRequestItem(
      appContext2,
      ROOT,
      [ana],
      "Review hooli entry",
      OTHER_PULL_REQUEST.url,
    );
    await saveNotificationSchedule(
      appContext2.sql.db(),
      ana.id,
      {
        days: [],
        end: "18:00",
        followSlack: false,
        start: "09:00",
        workingHoursOnly: true,
      },
      Date.now(),
    );
    expect(
      (
        await asAna.snooze(
          { threadId: ROOT, inboxItemId: hooli },
          wakeAtMs + 180_000,
        )
      ).status,
    ).toBe(201);
    await heartbeat(wakeAtMs + 180_000);
    expect(pushes).toHaveLength(3);
    expect(await wakeDelivery(hooli)).toEqual({
      skipReason: "outside_hours",
      status: "skipped",
    });

    expect((await asAna.act(acme, { action: "dismiss" })).status).toBe(200);
    expect(await wakeDelivery(acme)).toMatchObject({ status: "cleared" });
    await addPhone(appContext2, ana);
    const next = await execute(tools.add, ASK);
    expect(pushes[3]).toMatchObject({ close: [acme], tag: next.item.id });

    const nextRow = {
      threadId: tools.threadId,
      inboxItemId: next.item.id,
    };
    expect((await asAna.snooze(nextRow, wakeAtMs + 240_000)).status).toBe(201);
    await heartbeat(wakeAtMs + 240_000);
    expect(pushes[4]).toMatchObject({ tag: next.item.id });
    expect((await asAna.act(next.item.id, { action: "dismiss" })).status).toBe(
      200,
    );
    await execute(tools.add, ASK);
    expect((await getInboxItem(appContext2.sql.db(), notice))?.status).toBe(
      "done",
    );
    expect(pushes[5]?.["close"]).toEqual(
      expect.arrayContaining([notice, next.item.id, acme]),
    );
    expect(pushes[5]?.["close"]).toHaveLength(3);
  });
});
