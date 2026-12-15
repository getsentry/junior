import type { AppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { githubPlugin } from "@sentry/junior-github";
import type { User } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { defineJuniorPlugins } from "@/app";
import { runHeartbeat } from "@/chat/agent-dispatch/heartbeat";
import { createIdentityDispatcher } from "@/chat/agent-dispatch/identity";
import { recordAutomationExecution } from "@/automations/execution-stats";
import { juniorInboxItems } from "@/db/schema";
import {
  createEventAutomation,
  deleteEventAutomation,
  getEventAutomation,
  setEventAutomationStatus,
} from "@/automations/events/store";
import { automationRevision } from "@/automations/revision";
import { createEventAppPublisher } from "@/chat/events/app-publisher";
import {
  blockScheduledAutomation,
  readScheduledAutomation,
  saveScheduledAutomation,
} from "@/automations/schedules/tasks";
import type { ScheduledAutomation } from "@/automations/schedules/types";
import { measureSql } from "../../fixtures/sql-budget";
import { createThreadFixture, type ThreadFixture } from "../../fixtures/thread";
import {
  addItem,
  api,
  thread,
  NOTHING_SNOOZED,
  NOW_MS,
  PRIVATE_ROOT,
  ROOT,
  user,
} from "../../fixtures/snoozes";
import { useAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";

const testApp = useAppContext();

const HOUR_MS = 60 * 60 * 1000;
const PUBLIC_CHANNEL = {
  platform: "slack" as const,
  teamId: "T123",
  channelId: "CSNOOZE",
};

type Alert = {
  body: string;
  id: string;
  kind: string;
  owner: { id: string; kind: string };
  request?: { fields: { options: { label: string }[] }[] };
  status: string;
  title: string;
  visibility: string;
};

function scheduled(
  creator: User,
  overrides: Partial<ScheduledAutomation> = {},
): ScheduledAutomation {
  return {
    id: "sched_digest",
    conversationAccess: { audience: "channel", visibility: "public" },
    createdAtMs: NOW_MS,
    createdBy: { slackUserId: `U-${creator.email}` },
    creatorIdentityId: creator.identities.find(
      (identity) => identity.provider === "slack",
    )!.id,
    credentialMode: "creator",
    destination: PUBLIC_CHANNEL,
    nextRunAtMs: NOW_MS + HOUR_MS,
    outcomes: [],
    schedule: {
      description: "Every day",
      kind: "recurring",
      recurrence: {
        frequency: "daily",
        interval: 1,
        startDate: "2026-10-01",
        time: { hour: 9, minute: 0 },
      },
      timezone: "UTC",
    },
    status: "active",
    task: { kind: "instruction", instruction: "Post the daily digest." },
    title: "Daily digest",
    updatedAtMs: NOW_MS,
    ...overrides,
  };
}

function alertApi(app: AppContext, fixture: ThreadFixture, viewer: User) {
  const hono = new Hono<{ Variables: JuniorApiVariables }>();
  hono.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  hono.route(
    "/",
    createJuniorApi({
      app,
      conversationWorkQueue: fixture.queue,
    }),
  );
  return {
    ...api(app, fixture, viewer),
    alerts: async (automationId: string) => {
      const response = await hono.request(
        "http://localhost/api/inbox-items?owner=automation",
      );
      const { items } = (await response.json()) as { items: Alert[] };
      return items.filter(
        (item) => item.owner.id === automationId && item.status === "open",
      );
    },
    badge: async () => {
      const response = await hono.request(
        "http://localhost/api/inbox-items/count?include=automations",
      );
      return ((await response.json()) as { automations: number }).automations;
    },
    todoAlerts: async () => {
      const response = await hono.request(
        "http://localhost/api/inbox-items?for=viewer&owner=automation&sort=waiting",
      );
      const { items } = (await response.json()) as { items: Alert[] };
      return items.map((item) => item.title);
    },
    item: async (id: string) => {
      const response = await hono.request(
        `http://localhost/api/inbox-items/${id}`,
      );
      return { body: await response.json(), status: response.status };
    },
    step: (id: string, label: string) =>
      hono.request(`http://localhost/api/inbox-items/${id}/actions`, {
        body: JSON.stringify({
          action: "submit",
          answer: { values: { step: [label] } },
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    dismiss: (id: string) =>
      hono.request(`http://localhost/api/inbox-items/${id}/actions`, {
        body: JSON.stringify({ action: "dismiss" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
  };
}

describe("Automation alerts", () => {
  let fixture: ThreadFixture;
  const heartbeat = (app: AppContext) =>
    runHeartbeat({
      app: app,
      sendPluginTask: createVercelPluginTaskSender(app),
      conversationWorkQueue: fixture.queue,
      dispatchForIdentity: createIdentityDispatcher(app, {
        conversationWorkQueue: () => fixture.queue,
      }),
      events: createEventAppPublisher(app, {
        conversationWork: () => ({ queue: fixture.queue }),
      }),
      nowMs: Date.now(),
    });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW_MS);
    fixture = await createThreadFixture(testApp());
    await thread(testApp(), ROOT, "public");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("puts an Automation that needs attention in its creator's Inbox as an item", async () => {
    const creator = await user(testApp(), "creator@example.com");
    const reader = await user(testApp(), "reader@example.com");
    const asCreator = alertApi(testApp(), fixture, creator);
    const task = scheduled(creator, {
      status: "blocked",
      statusReason: "GitHub access expired.",
    });
    await saveScheduledAutomation(testApp(), testApp().sql.db(), task);
    await addItem(testApp(), ROOT, [creator], "Approve the digest rollout");

    const [blocked] = await asCreator.alerts(task.id);
    expect(blocked).toMatchObject({
      body: "Blocked: GitHub access expired. Fix the problem, then resume it.",
      kind: "action",
      owner: { id: task.id, kind: "automation" },
      visibility: "public",
    });
    expect((await asCreator.inbox()).count).toBe(2);
    expect(await asCreator.todoAlerts()).toEqual(["Daily digest"]);
    const asReader = alertApi(testApp(), fixture, reader);
    expect((await asReader.item(blocked!.id)).status).toBe(200);
    expect((await asReader.inbox()).count).toBe(0);

    const snooze = await asCreator.snooze(
      { inboxItemId: blocked!.id },
      NOW_MS + HOUR_MS,
    );
    expect(snooze.status).toBe(201);
    expect((await asCreator.inbox()).count).toBe(1);
    expect(await asCreator.todoAlerts()).toEqual([]);
    expect(await asCreator.snoozed()).toEqual({
      count: 1,
      items: ["Daily digest"],
    });

    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      status: "active",
      statusReason: undefined,
    });
    expect((await asCreator.item(blocked!.id)).body).toMatchObject({
      closeReason: "The Automation no longer needs attention.",
      status: "dismissed",
    });
    expect(await asCreator.snoozed()).toEqual(NOTHING_SNOOZED);

    await recordAutomationExecution(testApp(), task.id, {
      errorMessage: "Slack rejected the message.",
      executionId: "run-1",
      nowMs: NOW_MS,
      status: "failed",
    });
    const [failed] = await asCreator.alerts(task.id);
    expect(failed).toMatchObject({
      body: "Last run failed: Slack rejected the message.",
    });
    expect(failed!.id).not.toBe(blocked!.id);

    expect((await asCreator.dismiss(failed!.id)).status).toBe(200);
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      status: "paused",
    });
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      status: "active",
    });
    await recordAutomationExecution(testApp(), task.id, {
      executionId: "run-2",
      nowMs: NOW_MS + 1,
      status: "failed",
    });
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      status: "blocked",
      statusReason: "Slack access expired.",
    });
    expect(await asCreator.alerts(task.id)).toEqual([]);
    expect(await asCreator.todoAlerts()).toEqual([]);
    expect(await asCreator.badge()).toBe(0);

    vi.setSystemTime(NOW_MS + HOUR_MS);
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      status: "active",
    });
    await recordAutomationExecution(testApp(), task.id, {
      executionId: "run-3",
      nowMs: NOW_MS + HOUR_MS,
      status: "completed",
    });
    expect(await asCreator.alerts(task.id)).toEqual([]);
    await recordAutomationExecution(testApp(), task.id, {
      executionId: "run-4",
      nowMs: NOW_MS + HOUR_MS + 1,
      status: "failed",
    });
    const [again] = await asCreator.alerts(task.id);
    expect(again).toMatchObject({ body: "Last run failed." });
    expect(again!.id).not.toBe(failed!.id);

    await recordAutomationExecution(testApp(), task.id, {
      executionId: "run-5",
      nowMs: NOW_MS + HOUR_MS + 2,
      status: "completed",
    });
    expect(await asCreator.alerts(task.id)).toEqual([]);
    expect(await asCreator.todoAlerts()).toEqual([]);
    await recordAutomationExecution(testApp(), task.id, {
      executionId: "run-6",
      nowMs: NOW_MS + HOUR_MS + 3,
      status: "failed",
    });
    expect(await asCreator.todoAlerts()).toEqual(["Daily digest"]);
    expect(await asCreator.badge()).toBe(1);
  });

  it("runs again or pauses an Automation from its failed-run alert", async () => {
    const creator = await user(testApp(), "creator@example.com");
    const asCreator = alertApi(testApp(), fixture, creator);
    const task = scheduled(creator);
    await saveScheduledAutomation(testApp(), testApp().sql.db(), task);
    const steps = (alert: Alert | undefined) =>
      alert?.request?.fields[0]?.options.map((option) => option.label);

    await recordAutomationExecution(testApp(), task.id, {
      errorMessage: "Slack rejected the message.",
      executionId: "run-1",
      nowMs: NOW_MS,
      status: "failed",
    });
    const [failed] = await asCreator.alerts(task.id);
    expect(steps(failed)).toEqual(["Run again", "Pause"]);

    expect((await asCreator.step(failed!.id, "Run again")).status).toBe(200);
    expect(
      await readScheduledAutomation(testApp().sql.db(), task.id),
    ).toMatchObject({
      runNowAtMs: NOW_MS,
      status: "active",
    });
    expect((await asCreator.item(failed!.id)).body).toMatchObject({
      status: "done",
    });
    expect(await asCreator.alerts(task.id)).toEqual([]);

    expect(
      await blockScheduledAutomation(
        testApp(),
        testApp().sql.db(),
        task.id,
        "The token expired.",
      ),
    ).toBe(true);
    expect(
      (await asCreator.alerts(task.id)).map((alert) => alert.body),
    ).toEqual(["Blocked: The token expired. Fix the problem, then resume it."]);
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...(await readScheduledAutomation(testApp().sql.db(), task.id))!,
      status: "active",
    });
    expect(await asCreator.alerts(task.id)).toEqual([]);

    await recordAutomationExecution(testApp(), task.id, {
      executionId: "run-2",
      nowMs: NOW_MS + 1,
      status: "failed",
    });
    const [again] = await asCreator.alerts(task.id);
    expect(again!.id).not.toBe(failed!.id);
    expect((await asCreator.step(again!.id, "Pause")).status).toBe(200);
    expect(
      await readScheduledAutomation(testApp().sql.db(), task.id),
    ).toMatchObject({
      status: "paused",
    });
    expect(await asCreator.alerts(task.id)).toEqual([]);
    expect(await asCreator.todoAlerts()).toEqual([]);

    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
    const created = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    await createEventAutomation(created.context, created.context.sql.db(), {
      id: "event_digest",
      createdAtMs: NOW_MS,
      createdBy: { slackUserId: `U-${creator.email}` },
      creatorIdentityId: task.creatorIdentityId,
      credentialMode: "creator",
      destination: PUBLIC_CHANNEL,
      destinationVisibility: "public",
      outcomes: [],
      task: { kind: "instruction", instruction: "Post a digest of the PR." },
      title: "PR digest",
      trigger: {
        namespace: "github",
        resourceType: "pull_request",
        identifier: "GETSENTRY/JUNIOR#42",
        label: "PR 42",
        events: ["pull_request.merged"],
      },
    });
    await recordAutomationExecution(created.context, "event_digest", {
      executionId: "event-run-1",
      nowMs: NOW_MS,
      status: "failed",
    });
    const [eventAlert] = await asCreator.alerts("event_digest");
    expect(steps(eventAlert)).toEqual(["Pause"]);
    expect((await asCreator.step(eventAlert!.id, "Pause")).status).toBe(200);
    expect(
      await getEventAutomation(created.context.sql.db(), "event_digest"),
    ).toMatchObject({
      status: "paused",
    });
    expect(await asCreator.alerts("event_digest")).toEqual([]);
  });

  it("keeps the alert of a private Destination from other people", async () => {
    await thread(testApp(), PRIVATE_ROOT, "private");
    const creator = await user(testApp(), "creator@example.com");
    const reader = await user(testApp(), "reader@example.com");
    const task = scheduled(creator, {
      conversationAccess: { audience: "channel", visibility: "private" },
      destination: { ...PUBLIC_CHANNEL, channelId: "CPRIVATE" },
      status: "blocked",
      statusReason: "Missing credentials.",
    });
    await fixture.conversationStore.recordActivity({
      conversationId: "slack:CPRIVATE:1.000001",
      destination: task.destination,
      nowMs: NOW_MS,
      source: "slack",
      visibility: "private",
    });
    await saveScheduledAutomation(testApp(), testApp().sql.db(), task);

    const [alert] = await alertApi(testApp(), fixture, creator).alerts(task.id);
    expect(alert).toMatchObject({ visibility: "private" });
    expect(
      (await alertApi(testApp(), fixture, reader).item(alert!.id)).status,
    ).toBe(404);
  });

  it("adds the alert of an Automation that needed attention before alerts at the next heartbeat", async () => {
    const creator = await user(testApp(), "creator@example.com");
    const asCreator = alertApi(testApp(), fixture, creator);
    const task = scheduled(creator, {
      status: "blocked",
      statusReason: "GitHub access expired.",
    });
    await saveScheduledAutomation(testApp(), testApp().sql.db(), task);
    await testApp()
      .sql.db()
      .delete(juniorInboxItems)
      .where(eq(juniorInboxItems.subjectId, task.id));
    expect(await asCreator.alerts(task.id)).toEqual([]);

    await heartbeat(testApp());
    const [alert] = await asCreator.alerts(task.id);
    expect(alert).toMatchObject({
      body: "Blocked: GitHub access expired. Fix the problem, then resume it.",
    });

    expect((await asCreator.dismiss(alert!.id)).status).toBe(200);
    await heartbeat(testApp());
    expect(await asCreator.alerts(task.id)).toEqual([]);
  });

  it("reads the alerts of every Automation at a heartbeat in the same statements", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "");
    const created = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    const creator = await user(created.context, "creator@example.com");
    const asCreator = alertApi(created.context, fixture, creator);
    const unavailable = (id: string) =>
      createEventAutomation(created.context, created.context.sql.db(), {
        id,
        createdAtMs: NOW_MS,
        createdBy: { slackUserId: `U-${creator.email}` },
        creatorIdentityId: creator.identities.find(
          (identity) => identity.provider === "slack",
        )!.id,
        credentialMode: "creator",
        destination: PUBLIC_CHANNEL,
        destinationVisibility: "public",
        outcomes: [],
        task: { kind: "instruction", instruction: "Post a digest of the PR." },
        title: `PR digest ${id}`,
        trigger: {
          namespace: "github",
          resourceType: "pull_request",
          identifier: "GETSENTRY/JUNIOR#42",
          label: "PR 42",
          events: ["pull_request.merged"],
        },
      });
    await unavailable("event_one");
    await heartbeat(created.context);
    const one = await measureSql(() => heartbeat(created.context));

    await unavailable("event_two");
    await unavailable("event_three");
    const three = await measureSql(() => heartbeat(created.context));
    expect(three.sql.statements).toBe(one.sql.statements);
    for (const id of ["event_one", "event_two", "event_three"]) {
      const [alert] = await asCreator.alerts(id);
      expect(alert!.body).toMatch(/^Trigger unavailable: /);
    }
  });

  it("syncs the alert of an event trigger with the plugins at each heartbeat", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
    const created = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    const creator = await user(created.context, "creator@example.com");
    const asCreator = alertApi(created.context, fixture, creator);
    await createEventAutomation(created.context, created.context.sql.db(), {
      id: "event_digest",
      createdAtMs: NOW_MS,
      createdBy: { slackUserId: `U-${creator.email}` },
      creatorIdentityId: creator.identities.find(
        (identity) => identity.provider === "slack",
      )!.id,
      credentialMode: "creator",
      destination: PUBLIC_CHANNEL,
      destinationVisibility: "public",
      outcomes: [],
      task: { kind: "instruction", instruction: "Post a digest of the PR." },
      title: "PR digest",
      trigger: {
        namespace: "github",
        resourceType: "pull_request",
        identifier: "GETSENTRY/JUNIOR#42",
        label: "PR 42",
        events: ["pull_request.merged"],
      },
    });
    expect(await asCreator.alerts("event_digest")).toEqual([]);

    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "");
    await heartbeat(created.context);
    const [alert] = await asCreator.alerts("event_digest");
    expect(alert!.body).toMatch(/^Trigger unavailable: /);
    expect((await asCreator.inbox()).count).toBe(1);

    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
    await heartbeat(created.context);
    expect(await asCreator.alerts("event_digest")).toEqual([]);
    expect((await asCreator.inbox()).count).toBe(0);

    await recordAutomationExecution(created.context, "event_digest", {
      executionId: "event-run-1",
      nowMs: NOW_MS,
      status: "completed",
    });
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "");
    await heartbeat(created.context);
    const [lost] = await asCreator.alerts("event_digest");
    expect((await asCreator.dismiss(lost!.id)).status).toBe(200);
    await heartbeat(created.context);
    expect(await asCreator.alerts("event_digest")).toEqual([]);
    for (const status of ["paused", "active"] as const) {
      const current = await getEventAutomation(
        created.context.sql.db(),
        "event_digest",
      );
      await setEventAutomationStatus(
        created.context,
        created.context.sql.db(),
        "event_digest",
        status,
        automationRevision(current!),
      );
    }
    await heartbeat(created.context);
    expect(await asCreator.alerts("event_digest")).toEqual([]);
    vi.setSystemTime(NOW_MS + HOUR_MS);
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
    await heartbeat(created.context);

    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "");
    await heartbeat(created.context);
    expect(await asCreator.alerts("event_digest")).toHaveLength(1);
    await deleteEventAutomation(
      created.context,
      created.context.sql.db(),
      "event_digest",
    );
    expect(await asCreator.alerts("event_digest")).toEqual([]);
  });
});
