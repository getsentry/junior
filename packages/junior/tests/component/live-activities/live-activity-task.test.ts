import { generateKeyPairSync, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { createWebSource } from "@sentry/junior-plugin-api";
import { createJuniorApi, resolveViewerUser } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import {
  processPluginTask,
  scheduleSessionCompletedPluginTasks,
} from "@/chat/plugins/task-runner";
import { upsertTurnRecord } from "@/chat/task-execution/turn-cursor";
import { juniorLiveActivities, juniorThreads } from "@/db/schema";
import type { StoredThreadStatus } from "@/threads/sql/stored-status";
import { recordThreadParticipant } from "@/threads/sql/participants";
import { webActorFromUser } from "@/threads/web-input";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";
import { mswServer } from "../../msw/server";

useDatabase();

const testApp = useAppContext(() => {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    options: {
      apns: {
        keyId: "KEY1234567",
        privateKey: privateKey.export({
          format: "pem",
          type: "pkcs8",
        }) as string,
        teamId: "TEAM123456",
      },
    },
  };
});

const TOKEN = "cd".repeat(32);

async function api(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer!);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return app;
}

async function startActivity(email: string, threadId: string) {
  return await (
    await api(email)
  ).request(
    `http://localhost/api/threads/${encodeURIComponent(threadId)}/live-activities`,
    {
      body: JSON.stringify({ environment: "development", token: TOKEN }),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
  );
}

async function createThread(): Promise<string> {
  const app = testApp();
  const threadId = `local:web:${randomUUID()}`;
  await app.stores.threads.recordActivity({
    threadId,
    destination: { platform: "local", threadId },
    nowMs: Date.now(),
    sessionSource: createWebSource(threadId, "private"),
    source: "web",
    title: "Deploy status",
    visibility: "private",
  });
  const user = await resolveViewerUser(app, "alice@example.com");
  await recordThreadParticipant(app.sql, {
    actorIdentityId: (await resolveActorIdentityId(
      app,
      app.sql,
      webActorFromUser({ ...user!, displayName: "Alice Example" }),
    ))!,
    atMs: Date.now(),
    threadId,
  });
  return threadId;
}

async function completeTurn(
  threadId: string,
  turnId: string,
  status: StoredThreadStatus,
) {
  const app = testApp();
  const user = await resolveViewerUser(app, "alice@example.com");
  await upsertTurnRecord(app, {
    actor: webActorFromUser({ ...user!, displayName: "Alice Example" }),
    threadId,
    destination: { platform: "local", threadId },
    piMessages: [],
    sliceId: 1,
    source: createWebSource(threadId, "private"),
    state: "completed",
    surface: "internal",
    turnId,
  });
  await app.sql
    .db()
    .update(juniorThreads)
    .set({ status })
    .where(eq(juniorThreads.threadId, threadId));
  await scheduleSessionCompletedPluginTasks(
    app,
    { threadId, sessionId: turnId },
    async (message) => {
      if (message.plugin !== "live-activities") return;
      await processPluginTask(message, { app });
    },
  );
}

async function storedTokens(threadId: string) {
  const rows = await testApp()
    .sql.db()
    .select({ token: juniorLiveActivities.token })
    .from(juniorLiveActivities)
    .where(eq(juniorLiveActivities.threadId, threadId));
  return rows.map((row) => row.token);
}

describe("live activity task", () => {
  let apple: { body: any; headers: Headers }[];

  beforeEach(async () => {
    await testApp().state.connect();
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

  it("updates a Thread's Live Activity while it works and ends it when the work ends", async () => {
    const threadId = await createThread();
    expect((await startActivity("bob@example.com", threadId)).status).toBe(404);
    expect((await startActivity("alice@example.com", threadId)).status).toBe(
      200,
    );

    await completeTurn(threadId, "turn-1", "working");
    expect(apple).toHaveLength(1);
    expect(apple[0]!.headers.get("apns-push-type")).toBe("liveactivity");
    expect(apple[0]!.headers.get("apns-topic")).toBe(
      "io.sentry.junior.push-type.liveactivity",
    );
    expect(apple[0]!.body).toEqual({
      aps: {
        "content-state": { status: "working", title: "Deploy status" },
        event: "update",
        timestamp: expect.any(Number),
      },
    });
    expect(await storedTokens(threadId)).toEqual([TOKEN]);

    await completeTurn(threadId, "turn-2", "needs_input");
    expect(apple).toHaveLength(2);
    expect(apple[1]!.body.aps).toMatchObject({
      "content-state": { status: "needs_input", title: "Deploy status" },
      event: "end",
    });
    expect(await storedTokens(threadId)).toEqual([]);

    await completeTurn(threadId, "turn-3", "done");
    expect(apple).toHaveLength(2);
  });
});
