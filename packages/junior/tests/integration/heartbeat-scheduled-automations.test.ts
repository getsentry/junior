import type { AppContext } from "@/app/context";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Destination } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import {
  readScheduledAutomation,
  saveScheduledAutomation,
} from "@/chat/scheduled-automations/tasks";
import type { ScheduledAutomation } from "@/chat/scheduled-automations/types";
import type { JuniorDatabase } from "@/db/db";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { upsertIdentity } from "@/chat/identities/sql";
import {
  getDispatchConversationId,
  getDispatchRecord,
  getDispatchStorageKey,
  markDispatchBlocked,
  markDispatchCompleted,
} from "@/chat/agent-dispatch/store";
import { GET as heartbeat } from "@/handlers/heartbeat";
import { createIdentityDispatcher } from "@/chat/agent-dispatch/identity";
import { createEventAppPublisher } from "@/chat/events/app-publisher";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { useConfig } from "../fixtures/config";
import { installTestSkills } from "../fixtures/skill-dirs";
import { createWaitUntilCollector } from "../fixtures/wait-until";
import { getCapturedSlackApiCalls } from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

vi.hoisted(() => {
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
});

const TEST_NOW_MS = Date.parse("2026-05-26T12:05:00.000Z");
const TEST_RUN_AT_MS = Date.parse("2026-05-26T12:00:00.000Z");
const SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} satisfies Destination;
let conversationWorkQueue = createConversationWorkQueueTestAdapter();
let creatorIdentityId = "";

function testHeartbeat(
  context: AppContext,
  request: Parameters<typeof heartbeat>[0],
  waitUntil: Parameters<typeof heartbeat>[1],
  options: Partial<Parameters<typeof heartbeat>[2]> = {},
) {
  const queue = options.conversationWorkQueue ?? conversationWorkQueue;
  return heartbeat(request, waitUntil, {
    app: context,
    conversationWorkQueue: queue,
    sendPluginTask:
      options.sendPluginTask ?? createVercelPluginTaskSender(context),
    dispatchForIdentity:
      options.dispatchForIdentity ??
      createIdentityDispatcher(context, {
        conversationWorkQueue: () => queue,
      }),
    events:
      options.events ??
      createEventAppPublisher(context, {
        conversationWork: () => ({ queue }),
      }),
  });
}

/** Run one authorized heartbeat and wait for the work it started. */
async function runAuthorizedHeartbeat(app: AppContext): Promise<void> {
  const waitUntil = createWaitUntilCollector();
  const response = await testHeartbeat(
    app,
    new Request("https://example.invalid/api/internal/heartbeat", {
      headers: { authorization: "Bearer heartbeat-secret" },
    }),
    waitUntil.fn,
  );
  expect(response.status).toBe(202);
  await waitUntil.flush();
}

const scheduledAutomationDb = (app: AppContext): JuniorDatabase => app.sql.db();
async function readScheduledRun(db: JuniorDatabase, id: string) {
  const [row] = await db
    .select()
    .from(juniorAutomationRuns)
    .where(eq(juniorAutomationRuns.id, id));
  return row;
}

function createTask(
  overrides: Partial<ScheduledAutomation> = {},
): ScheduledAutomation {
  const nextRunAtMs = TEST_RUN_AT_MS;
  return {
    id: "sched_plugin_1",
    conversationAccess: { audience: "channel", visibility: "public" },
    createdAtMs: nextRunAtMs,
    createdBy: { slackUserId: "U123" },
    creatorIdentityId,
    credentialMode: "system",
    destination: SLACK_DESTINATION,
    outcomes: [{ action: "send_message", destination: SLACK_DESTINATION }],
    nextRunAtMs,
    schedule: {
      description: "Once at noon",
      kind: "one_off",
      timezone: "UTC",
    },
    status: "active",
    task: {
      kind: "instruction",
      instruction: "Post a digest. Summarize the latest state.",
    },
    updatedAtMs: nextRunAtMs,
    ...overrides,
  };
}

function createDailyTask(
  overrides: Partial<ScheduledAutomation> = {},
): ScheduledAutomation {
  const nextRunAtMs = Date.parse("2026-05-24T12:00:00.000Z");
  return createTask({
    id: "sched_plugin_daily",
    createdAtMs: nextRunAtMs,
    nextRunAtMs,
    schedule: {
      description: "Daily at noon UTC",
      kind: "recurring",
      timezone: "UTC",
      recurrence: {
        frequency: "daily",
        interval: 1,
        startDate: "2026-05-24",
        time: {
          hour: 12,
          minute: 0,
        },
      },
    },
    updatedAtMs: nextRunAtMs,
    ...overrides,
  });
}

describe("scheduled automation heartbeat", () => {
  const originalFetch = global.fetch;

  let appContext: AppContext;
  beforeEach(async () => {
    conversationWorkQueue = createConversationWorkQueueTestAdapter();
    vi.useFakeTimers({ now: TEST_NOW_MS });
    appContext = useConfig(
      testApp(),
      {},
      {
        JUNIOR_SCHEDULER_SECRET: "heartbeat-secret",
        JUNIOR_BASE_URL: "https://junior.example.com",
        JUNIOR_SECRET: "dispatch-secret",
      },
    );
    creatorIdentityId = (
      await upsertIdentity(appContext, appContext.sql, {
        kind: "user",
        provider: "slack",
        providerTenantId: "T123",
        providerSubjectId: "U123",
      })
    ).id;
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("dispatches and reconciles scheduled runs from the core heartbeat", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response("Accepted", { status: 202 });
    });
    global.fetch = fetchMock;
    const db = scheduledAutomationDb(appContext);
    await saveScheduledAutomation(
      appContext,
      db,
      createTask({
        createdBy: {
          slackUserId: "U039RR91S",
          userName: "U039RR91S",
          fullName: "W039RR91S",
        },
        schedule: {
          description: "Once\nat noon",
          kind: "one_off",
          timezone: "UTC",
        },
        task: {
          kind: "instruction",
          instruction:
            "Post a digest for the Automation creator. Summarize the latest state.",
        },
      }),
    );

    await runAuthorizedHeartbeat(appContext);

    const running = await readScheduledRun(
      db,
      `sched_plugin_1:${TEST_RUN_AT_MS}`,
    );
    // The run stores the Automation version that it dispatched.
    expect(running).toMatchObject({
      automationVersion: 1,
      status: "running",
      dispatchId: expect.any(String),
    });
    // The run links its Conversation when it is dispatched.
    expect(running?.conversationId).toBe(
      getDispatchConversationId({ id: running!.dispatchId! }),
    );
    await expect(
      appContext.stores.conversations.get({
        conversationId: running!.conversationId!,
      }),
    ).resolves.toMatchObject({ kind: "automation" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(conversationWorkQueue.sentRecords()).toHaveLength(1);
    const dispatchRecord = await getDispatchRecord(
      appContext,
      running!.dispatchId!,
    );
    expect(dispatchRecord?.input).toMatch(/^<task>\n/);
    expect(dispatchRecord?.input).toContain("<created-by><@U039RR91S>.");
    // The run gets the creator mention, not the stored phrase.
    expect(dispatchRecord?.input).toContain(
      "<instructions>Post a digest for <@U039RR91S>. Summarize the latest state.</instructions>",
    );
    expect(dispatchRecord?.destination).toEqual(SLACK_DESTINATION);
    expect(dispatchRecord?.destinationVisibility).toBe("public");
    expect(dispatchRecord?.source).toEqual({
      kind: "scheduled_automation",
      automationId: "sched_plugin_1",
      automationRunId: `sched_plugin_1:${TEST_RUN_AT_MS}`,
    });
    expect(dispatchRecord?.metadata).toMatchObject({
      runId: `sched_plugin_1:${TEST_RUN_AT_MS}`,
      schedule: "Once at noon",
      scheduleKind: "one_off",
      scheduledFor: "2026-05-26T12:00:00.000Z",
      runningAt: "2026-05-26T12:05:00.000Z",
      taskId: "sched_plugin_1",
      timezone: "UTC",
    });
    expect(dispatchRecord?.metadata).not.toHaveProperty("creatorSlackUserId");
    expect(dispatchRecord?.metadata).not.toHaveProperty("creatorUserName");
    expect(dispatchRecord?.metadata).not.toHaveProperty("creatorFullName");
    expect(dispatchRecord?.replyAttribution).toEqual({
      label: "Automation",
    });

    await markDispatchCompleted(
      appContext,
      running!.dispatchId!,
      "1700000000.000001",
    );

    await runAuthorizedHeartbeat(appContext);

    await expect(readScheduledRun(db, running!.id)).resolves.toMatchObject({
      automationVersion: 1,
      status: "completed",
      resultMessageTs: "1700000000.000001",
    });
    await expect(
      readScheduledAutomation(db, "sched_plugin_1"),
    ).resolves.toMatchObject({
      lastRunAtMs: Date.parse("2026-05-26T12:00:00.000Z"),
      status: "completed",
    });
  }, 30_000);

  it.each([
    {
      conversationAccess: {
        audience: "channel",
        visibility: "public",
      } as const,
      destination: SLACK_DESTINATION,
      label: "channel",
    },
    {
      conversationAccess: {
        audience: "direct",
        visibility: "private",
      } as const,
      destination: { ...SLACK_DESTINATION, channelId: "D123" },
      label: "DM",
    },
  ])(
    "binds creator credentials to the scheduled automation dispatch in a $label",
    async ({ conversationAccess, destination }) => {
      const db = scheduledAutomationDb(appContext);
      await saveScheduledAutomation(
        appContext,
        db,
        createTask({
          conversationAccess,
          credentialMode: "creator",
          destination,
        }),
      );

      await runAuthorizedHeartbeat(appContext);

      const running = await readScheduledRun(
        db,
        `sched_plugin_1:${TEST_RUN_AT_MS}`,
      );
      expect(running?.dispatchId).toEqual(expect.any(String));
      await expect(
        getDispatchRecord(appContext, running!.dispatchId!),
      ).resolves.toMatchObject({
        credentialSubject: {
          type: "user",
          userId: "U123",
          allowedWhen: "scheduled-automation",
          taskId: "sched_plugin_1",
          binding: {
            type: "scheduled-automation",
            plugin: "scheduler",
            taskId: "sched_plugin_1",
            signature: expect.any(String),
          },
        },
        destination,
      });
      expect(getCapturedSlackApiCalls("conversations.info")).toHaveLength(0);
    },
    30_000,
  );

  it.each([
    { case: "blocks it", change: undefined, status: "blocked", notices: 1 },
    // The creator moved the schedule during the run, so it stays active.
    {
      case: "keeps it active",
      change: { nextRunAtMs: TEST_RUN_AT_MS + 24 * 60 * 60 * 1000 },
      status: "active",
      notices: 0,
    },
    // The creator paused it during the run. The dashboard shows paused, so
    // a notice that says blocked would be wrong.
    {
      case: "keeps it paused",
      change: { status: "paused" as const },
      status: "paused",
      notices: 0,
    },
  ])(
    "tells the creator about a blocked run only when the heartbeat $case",
    async ({ change, status, notices: expectedNotices }) => {
      const db = scheduledAutomationDb(appContext);
      await saveScheduledAutomation(appContext, db, createTask());
      const notices = () => getCapturedSlackApiCalls("conversations.open");
      await runAuthorizedHeartbeat(appContext);
      const run = await readScheduledRun(
        db,
        `sched_plugin_1:${TEST_RUN_AT_MS}`,
      );
      await markDispatchBlocked(
        appContext,
        run!.dispatchId!,
        "Channel archived.",
      );
      if (change) {
        const current = await readScheduledAutomation(db, "sched_plugin_1");
        await saveScheduledAutomation(appContext, db, {
          ...current!,
          ...change,
        });
      }
      // The Scheduled automation is still active, so no notice goes yet.
      expect(notices()).toHaveLength(0);
      await runAuthorizedHeartbeat(appContext);
      await runAuthorizedHeartbeat(appContext);
      const task = await readScheduledAutomation(db, "sched_plugin_1");
      expect(task).toMatchObject({ status });
      expect(notices()).toHaveLength(expectedNotices);
    },
    30_000,
  );

  it("keeps a run's Conversation when its dispatch fails after the link", async () => {
    const db = scheduledAutomationDb(appContext);
    const task = createTask();
    await saveScheduledAutomation(appContext, db, task);
    // The dispatch links the run to its Conversation, then the queue fails.
    // Work that the Conversation already holds still belongs to the run.
    conversationWorkQueue.rejectSends();
    await runAuthorizedHeartbeat(appContext);

    const run = await readScheduledRun(db, `${task.id}:${TEST_RUN_AT_MS}`);
    expect(run).toMatchObject({ dispatchId: null });
    expect(run?.status).not.toBe("running");
    expect(run?.conversationId).toEqual(expect.any(String));
    await expect(
      appContext.stores.conversations.get({
        conversationId: run!.conversationId!,
      }),
    ).resolves.toMatchObject({ kind: "automation" });
  }, 30_000);

  it("settles a run whose Scheduled automation was deleted while it ran", async () => {
    const db = scheduledAutomationDb(appContext);
    const task = createTask();
    await saveScheduledAutomation(appContext, db, task);
    await runAuthorizedHeartbeat(appContext);
    const running = await readScheduledRun(db, `${task.id}:${TEST_RUN_AT_MS}`);
    await saveScheduledAutomation(appContext, db, {
      ...task,
      nextRunAtMs: undefined,
      status: "deleted",
    });

    await markDispatchCompleted(appContext, running!.dispatchId!);
    await runAuthorizedHeartbeat(appContext);

    await expect(readScheduledRun(db, running!.id)).resolves.toMatchObject({
      status: "completed",
    });
  }, 30_000);

  it("fails scheduled runs when their dispatch record disappeared", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response("Accepted", { status: 202 });
    });
    global.fetch = fetchMock;
    const db = scheduledAutomationDb(appContext);
    await saveScheduledAutomation(appContext, db, createTask());

    await runAuthorizedHeartbeat(appContext);

    const running = await readScheduledRun(
      db,
      `sched_plugin_1:${TEST_RUN_AT_MS}`,
    );
    expect(running).toMatchObject({
      status: "running",
      dispatchId: expect.any(String),
    });
    const state = appContext.state;
    await state.connect();
    await state.delete(getDispatchStorageKey(running!.dispatchId!));

    await runAuthorizedHeartbeat(appContext);

    await expect(readScheduledRun(db, running!.id)).resolves.toMatchObject({
      status: "failed",
      errorMessage: "Scheduled automation dispatch record is missing.",
    });
    await expect(
      readScheduledAutomation(db, "sched_plugin_1"),
    ).resolves.toMatchObject({
      status: "deleted",
    });
  }, 30_000);

  it("fails a run whose dispatch does not finish within a day", async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const db = scheduledAutomationDb(appContext);
    const task = createDailyTask({ nextRunAtMs: TEST_RUN_AT_MS });
    await saveScheduledAutomation(appContext, db, task);
    await runAuthorizedHeartbeat(appContext);
    const stuck = await readScheduledRun(db, `${task.id}:${TEST_RUN_AT_MS}`);
    expect(stuck).toMatchObject({ status: "running" });

    // The dispatch never finishes.
    vi.setSystemTime(TEST_NOW_MS + dayMs + 60_000);
    await runAuthorizedHeartbeat(appContext);

    await expect(readScheduledRun(db, stuck!.id)).resolves.toMatchObject({
      status: "failed",
      errorMessage: "Scheduled automation run did not finish within 24 hours.",
    });
    // The run no longer blocks the Scheduled automation.
    await expect(readScheduledAutomation(db, task.id)).resolves.toMatchObject({
      status: "active",
      nextRunAtMs: TEST_RUN_AT_MS + 2 * dayMs,
    });
  }, 30_000);

  it("dispatches a skill run with the skill named in the dispatch", async () => {
    const { remove: removeSkills, app: configured } = await installTestSkills(
      appContext,
      [
        {
          name: "manual-digest",
          description: "Post the manual digest.",
          body: "Post the digest.",
          disableModelInvocation: true,
        },
      ],
    );
    try {
      const db = scheduledAutomationDb(configured);
      await saveScheduledAutomation(
        configured,
        db,
        createTask({
          task: {
            kind: "skill",
            skill: "manual-digest",
            context: "Only cover getsentry/junior.",
          },
        }),
      );

      await runAuthorizedHeartbeat(configured);

      const running = await readScheduledRun(
        db,
        `sched_plugin_1:${TEST_RUN_AT_MS}`,
      );
      expect(running?.status).toBe("running");
      const dispatchRecord = await getDispatchRecord(
        configured,
        running!.dispatchId!,
      );
      // The agent run invokes the skill from this field, not from the text.
      expect(dispatchRecord?.skill).toBe("manual-digest");
      expect(dispatchRecord?.input).toContain(
        [
          "Run the $manual-digest skill. The instructions below add context for this run.",
          "<instructions>Only cover getsentry/junior.</instructions>",
        ].join("\n"),
      );
    } finally {
      await removeSkills();
    }
  }, 30_000);

  it("blocks a skill run when the skill is no longer installed", async () => {
    const db = scheduledAutomationDb(appContext);
    await saveScheduledAutomation(
      appContext,
      db,
      createTask({ task: { kind: "skill", skill: "removed-digest" } }),
    );

    await runAuthorizedHeartbeat(appContext);

    const reason =
      "The skill removed-digest is no longer installed. Choose another skill or switch to an instruction.";
    await expect(
      readScheduledRun(db, `sched_plugin_1:${TEST_RUN_AT_MS}`),
    ).resolves.toMatchObject({
      status: "blocked",
      errorMessage: reason,
      dispatchId: null,
    });
    await expect(
      readScheduledAutomation(db, "sched_plugin_1"),
    ).resolves.toMatchObject({ status: "blocked", statusReason: reason });
    expect(conversationWorkQueue.sentRecords()).toHaveLength(0);
    // The creator hears that the Automation is blocked.
    expect(getCapturedSlackApiCalls("conversations.open")).toHaveLength(1);
  }, 30_000);

  it("skips old recurring occurrences and advances to the next future run", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response("Accepted", { status: 202 });
    });
    global.fetch = fetchMock;
    const db = scheduledAutomationDb(appContext);
    const task = createDailyTask();
    await saveScheduledAutomation(appContext, db, task);

    await runAuthorizedHeartbeat(appContext);

    await expect(
      readScheduledRun(db, `${task.id}:${task.nextRunAtMs}`),
    ).resolves.toMatchObject({
      status: "skipped",
      errorMessage: expect.stringContaining("more than 24 hours late"),
    });
    await expect(readScheduledAutomation(db, task.id)).resolves.toMatchObject({
      status: "active",
      nextRunAtMs: Date.parse("2026-05-27T12:00:00.000Z"),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  }, 30_000);

  it("dedupes equivalent old recurring tasks during heartbeat recovery", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response("Accepted", { status: 202 });
    });
    global.fetch = fetchMock;
    const db = scheduledAutomationDb(appContext);
    const first = createDailyTask({
      id: "sched_plugin_duplicate_a",
      createdAtMs: Date.parse("2026-05-24T12:00:00.000Z"),
    });
    const duplicate = createDailyTask({
      id: "sched_plugin_duplicate_b",
      createdAtMs: Date.parse("2026-05-24T12:00:01.000Z"),
    });
    await saveScheduledAutomation(appContext, db, first);
    await saveScheduledAutomation(appContext, db, duplicate);

    await runAuthorizedHeartbeat(appContext);

    await expect(
      readScheduledRun(db, `${duplicate.id}:${duplicate.nextRunAtMs}`),
    ).resolves.toMatchObject({
      status: "skipped",
      errorMessage: expect.stringContaining(
        "Duplicate stale scheduled automation was skipped",
      ),
    });
    await expect(readScheduledAutomation(db, first.id)).resolves.toMatchObject({
      status: "active",
      nextRunAtMs: Date.parse("2026-05-27T12:00:00.000Z"),
    });
    const duplicateTask = await readScheduledAutomation(db, duplicate.id);
    expect(duplicateTask).toMatchObject({
      status: "deleted",
      statusReason: expect.stringContaining(first.id),
    });
    expect(duplicateTask).not.toHaveProperty("nextRunAtMs");
    expect(fetchMock).not.toHaveBeenCalled();
  }, 30_000);
});
