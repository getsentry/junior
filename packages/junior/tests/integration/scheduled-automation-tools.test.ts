import type { AppContext } from "@/app/context";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { createAutomationTool } from "@/automations/tools/create";
import type { EventCatalog } from "@/chat/events/catalog";
import { createUpdateAutomationTool } from "@/automations/tools/update";
import { deleteAutomationOperation } from "@/automations/operations/delete-automation";
import { runAutomationNowOperation } from "@/automations/operations/run-automation-now";
import { searchAutomationsOperation } from "@/automations/operations/search-automations";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  automationToolContext,
  type AutomationToolContext,
} from "@/automations/tool-access";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  claimDueScheduledRun,
  markScheduledRunFailed,
} from "@/automations/schedules/runs";
import {
  listScheduledAutomations as listStoredTasks,
  listScheduledAutomationsForTeam as listStoredTasksForTeam,
  readScheduledAutomation as readStoredTask,
  saveScheduledAutomation,
} from "@/automations/schedules/tasks";
import type { ScheduledAutomation } from "@/automations/schedules/types";
import { getPluginTools } from "@/chat/plugins/hooks/tools";
import { listConversationAnnotations } from "@/chat/plugins/annotations";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import type { ToolExecuteOptions } from "@/chat/tool-support/definition";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { JuniorDatabase } from "@/db/db";
import { juniorIdentities, juniorUsers } from "@/db/schema";
import { readUserTimezone } from "@/chat/identities/sql";
import {
  createJuniorSqlFixture,
  type LocalJuniorSqlFixture,
} from "../fixtures/sql";
import { useConfig } from "../fixtures/config";
import {
  createSlackSource,
  createWebSource,
  type SlackActor,
  type SlackSource,
} from "@sentry/junior-plugin-api";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
} from "../msw/handlers/slack-api";
import {
  authTestOk,
  conversationsInfoOk,
  usersInfoOk,
} from "../fixtures/slack/factories/api";
import { createTestAppContext, useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;
vi.hoisted(() => {
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
});

const TEST_TEAM_ID = `TSCHEDULE${Date.now()}`;
// These tests create only scheduled automations.
const NO_EVENTS: EventCatalog = {};
let currentFixture: LocalJuniorSqlFixture | undefined;
let toolCallSequence = 0;

async function useSchedulerSqlPlugin(app: AppContext) {
  const fixture = await createJuniorSqlFixture();
  vi.spyOn(app.sql, "db").mockReturnValue(fixture.sql.db());
  for (const conversationId of [
    "test:schedule-cards",
    "slack:DDM:1700000000.100000",
  ]) {
    await app.stores.conversations.recordActivity({
      conversationId,
      destination: { platform: "local", conversationId },
      source: "local",
      nowMs: Date.now(),
    });
  }
  return fixture;
}

/** Store the Slack identity that Slack turns store before tools run. */
async function storeSlackIdentity(
  app: AppContext,
  teamId: string,
  userId: string,
) {
  const identity = {
    id: `identity:${teamId}:${userId}`,
    provider: "slack",
    providerSubjectId: userId,
    providerTenantId: teamId,
  };
  const now = new Date();
  await app.sql
    .db()
    .insert(juniorIdentities)
    .values({ ...identity, kind: "user", createdAt: now, updatedAt: now })
    .onConflictDoNothing();
  return identity;
}

/**
 * Build the tool context that runtime wiring builds for one Slack message
 * Turn. `source` replaces the Slack message Source.
 */
function createContext(
  appContext: AppContext,
  overrides: Partial<Omit<AutomationToolContext, "actor">> & {
    actor?: SlackActor;
    channelId?: string;
    linkedUser?: boolean;
    source?: SlackSource;
    teamId?: string;
  } = {},
): AutomationToolContext & { runtime: ToolRuntimeContext } {
  const {
    actor: actorOverride,
    channelId = "C123",
    linkedUser,
    source: sourceOverride,
    teamId = TEST_TEAM_ID,
    ...contextOverrides
  } = overrides;
  const actor = actorOverride ?? {
    platform: "slack" as const,
    teamId,
    userId: "U123",
    userName: "dcramer",
    fullName: "David Cramer",
  };
  const identity = {
    id: `identity:${actor.teamId}:${actor.userId}`,
    provider: "slack",
    providerSubjectId: actor.userId,
    providerTenantId: actor.teamId,
  };
  const user =
    linkedUser === false
      ? undefined
      : {
          email: `${actor.userId.toLowerCase()}@example.com`,
          id: `user:${actor.userId}`,
          identities: [identity],
        };
  const source =
    sourceOverride ??
    createSlackSource({
      teamId,
      channelId,
      visibility: channelId.startsWith("C") ? "public" : "private",
    });
  const runtime = {
    app: appContext,
    conversationId: "test:schedule-cards",
    source,
    destination: { platform: "slack", teamId, channelId },
    actor,
    userText: "schedule this weekly",
    turnTools: rootTurnTools,
    resolveActorIdentity: async () => ({
      identity: await storeSlackIdentity(
        appContext,
        actor.teamId,
        actor.userId,
      ),
      ...(user ? { user } : undefined),
    }),
  } as ToolRuntimeContext;
  return {
    ...automationToolContext(runtime),
    runtime,
    now: () => Date.parse("2026-05-24T12:00:00.000Z"),
    ...contextOverrides,
  };
}

async function executeTool<TOutput>(
  tool: {
    execute?: (
      input: unknown,
      options: ToolExecuteOptions,
    ) => Promise<TOutput> | TOutput;
    prepareArguments?: (input: unknown) => unknown;
  },
  input: unknown,
  options: ToolExecuteOptions = {},
): Promise<TOutput> {
  if (typeof tool?.execute !== "function") {
    throw new Error("tool execute function missing");
  }
  const prepared = tool.prepareArguments?.(input) ?? input;
  return await tool.execute(prepared, {
    toolCallId: `test-scheduler-call-${toolCallSequence++}`,
    ...options,
  });
}

async function executeRegisteredTool<TDetails>(
  tool: {
    execute?: (input: unknown, options: {}) => Promise<unknown> | unknown;
    prepareArguments?: (input: unknown) => unknown;
  },
  input: unknown,
): Promise<TDetails> {
  if (typeof tool?.execute !== "function") {
    throw new Error("tool execute function missing");
  }
  return (await tool.execute(tool.prepareArguments?.(input) ?? input, {
    toolCallId: `test-scheduler-call-${toolCallSequence++}`,
  })) as TDetails;
}

function schedulerDb(): JuniorDatabase {
  if (!currentFixture) {
    throw new Error("Scheduler SQL database is not initialized");
  }
  return currentFixture.sql.db();
}

function queueSlackTimezone(userId: string, tz: string) {
  queueSlackApiResponse("users.info", { body: usersInfoOk({ userId, tz }) });
}

async function insertUser(userId: string, timezone?: string) {
  const now = new Date("2026-05-24T12:00:00.000Z");
  await schedulerDb()
    .insert(juniorUsers)
    .values({
      id: `user:${userId}`,
      primaryEmail: `${userId.toLowerCase()}@example.com`,
      primaryEmailNormalized: `${userId.toLowerCase()}@example.com`,
      timezone: timezone ?? null,
      createdAt: now,
      updatedAt: now,
    });
}

function slackActor(userId: string) {
  return { platform: "slack" as const, teamId: TEST_TEAM_ID, userId };
}

async function readScheduledAutomation(id: string) {
  return await readStoredTask(schedulerDb(), id);
}

async function listScheduledAutomationsForTeam(teamId: string) {
  return await listStoredTasksForTeam(schedulerDb(), teamId);
}

async function listScheduledAutomations() {
  return await listStoredTasks(schedulerDb());
}

async function initializeSchedulerSqlStore(app: AppContext): Promise<void> {
  currentFixture = await useSchedulerSqlPlugin(app);
}

async function cleanupSchedulerSqlStore(): Promise<void> {
  await currentFixture?.close();
  currentFixture = undefined;
}

async function createTask(
  app: AppContext,
  context = createContext(app),
  overrides: Record<string, unknown> = {},
) {
  const tool = createAutomationTool(app, context, NO_EVENTS);
  return await executeTool(tool, {
    instruction:
      "Weekly issue digest: Summarize open scheduler issues and post a concise summary.",
    trigger: {
      type: "schedule",
      schedule: {
        kind: "recurring",
        frequency: "weekly",
        time: "09:00",
        weekdays: ["monday"],
        timezone: "America/Los_Angeles",
      },
    },
    ...overrides,
  });
}

describe("Scheduled automation tools", () => {
  beforeEach(async () => {
    await initializeSchedulerSqlStore(testApp());
  });

  afterEach(async () => {
    vi.useRealTimers();
    await cleanupSchedulerSqlStore();
    vi.restoreAllMocks();
  });

  it("exposes a required structured schedule without model-computed timestamps", async () => {
    const createTool = createAutomationTool(
      testApp(),
      createContext(testApp()),
      NO_EVENTS,
    );
    const updateTool = createUpdateAutomationTool(
      testApp(),
      createContext(testApp()),
      NO_EVENTS,
    );
    const deleteTool = createAgentOperationTool(
      deleteAutomationOperation,
      createContext(testApp()).runtime,
    );
    const runNowTool = createAgentOperationTool(
      runAutomationNowOperation,
      createContext(testApp()).runtime,
    );
    const listTool = createAgentOperationTool(
      searchAutomationsOperation,
      createContext(testApp()).runtime,
    );
    const schema = createTool.inputSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };

    expect(createTool.approvalMode).toBe("review");
    expect(updateTool.approvalMode).toBe("review");
    expect(deleteTool.approvalMode).toBe("review");
    expect(runNowTool.approvalMode).toBe("review");
    // Read-only listing stays outside Guardian; mutating schedule tools do not.
    expect(listTool.approvalMode).toBeUndefined();
    expect(schema.required).toContain("trigger");
    expect(schema.properties).not.toHaveProperty("nextRunAt");
    expect(schema.properties).not.toHaveProperty("schedule_kind");
    expect(
      (updateTool.inputSchema as { properties?: Record<string, unknown> })
        .properties,
    ).toHaveProperty("credential_mode");
  });

  it("accepts a structured relative one-off schedule", async () => {
    const tool = createAutomationTool(
      testApp(),
      createContext(testApp()),
      NO_EVENTS,
    );

    expect(
      tool.prepareArguments?.({
        instruction: "Remind Greg to drink water.",
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timezone: null,
            timing: { type: "after", value: 1, unit: "minute" },
          },
        },
      }),
    ).toMatchObject({
      trigger: {
        type: "schedule",
        schedule: {
          kind: "one_off",
          timezone: null,
          timing: { type: "after" },
        },
      },
    });
  });

  it("creates a channel task from a thread", async () => {
    const context = createContext(testApp(), {
      source: createSlackSource({
        teamId: TEST_TEAM_ID,
        channelId: "C123",
        threadTs: "1700000000.000100",
        visibility: "public",
      }),
    });
    const created = await createTask(testApp(), context, {
      title: "Weekly issue digest",
      outcomes: [
        {
          action: "send_message",
          destination: "current_conversation",
        },
      ],
    });

    expect(created).toMatchObject({
      automation: {
        destination: { channel: "C123", thread: null },
        outcomes: [
          {
            destination: { channel: "C123", thread: null },
          },
        ],
      },
    });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      destination: { channelId: "C123" },
      outcomes: [{ destination: { channelId: "C123" } }],
    });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.not.toHaveProperty("destination.threadTs");
  });

  it("stores a direct message outcome created from a channel", async () => {
    const created = await createTask(testApp(), createContext(testApp()), {
      outcomes: [
        {
          action: "send_message",
          destination: "task_creator",
        },
      ],
    });

    expect(getCapturedSlackApiCalls("conversations.open")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ users: "U123" }),
      }),
    ]);
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      destination: { channelId: "C123" },
      outcomes: [
        {
          action: "send_message",
          destination: {
            channelId: "D0TEST",
            platform: "slack",
            teamId: TEST_TEAM_ID,
          },
        },
      ],
    });
  });

  it("creates and lists tasks only for the active Slack conversation", async () => {
    const created = await createTask(testApp(), createContext(testApp()), {
      title: "Weekly issue digest",
    });
    expect(created).toMatchObject({
      objectCards: [
        {
          kind: "object",
          objectType: "automation",
          plugin: "junior",
          key: created.automation.id,
          title: "Weekly issue digest",
        },
      ],
    });
    // The saved card names the Automation as its subject.
    expect(
      await listConversationAnnotations(
        testApp().sql.db(),
        "test:schedule-cards",
      ),
    ).toEqual([
      expect.objectContaining({
        key: created.automation.id,
        subject: { id: created.automation.id, kind: "automation" },
      }),
    ]);
    expect(created).toMatchObject({
      automation: {
        conversation_access: {
          audience: "channel",
          visibility: "public",
        },
        credential_mode: "system",
        outcomes: [],
        status: "active",
        task: {
          kind: "instruction",
          instruction:
            "Weekly issue digest: Summarize open scheduler issues and post a concise summary.",
        },
        recurrence: {
          frequency: "weekly",
          interval: 1,
          weekdays: [1],
        },
        next_run_at: "2026-05-25T16:00:00.000Z",
      },
    });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      creatorIdentityId: `identity:${TEST_TEAM_ID}:U123`,
    });
    expect(created).not.toHaveProperty("data");

    const listed = await executeTool(
      createAgentOperationTool(
        searchAutomationsOperation,
        createContext(testApp()).runtime,
      ),
      {},
    );
    expect(listed).toMatchObject({
      automations: [
        {
          task: {
            kind: "instruction",
            instruction:
              "Weekly issue digest: Summarize open scheduler issues and post a concise summary.",
          },
          schedule: "Every week on Monday at 09:00 (America/Los_Angeles)",
        },
      ],
    });
    expect(listed).not.toHaveProperty("data");
    expect(listed).not.toHaveProperty("cards");

    const sameChannelOtherThread = await executeTool(
      createAgentOperationTool(
        searchAutomationsOperation,
        createContext(testApp()).runtime,
      ),
      {},
    );
    expect(sameChannelOtherThread).toMatchObject({
      automations: [
        {
          task: {
            kind: "instruction",
            instruction:
              "Weekly issue digest: Summarize open scheduler issues and post a concise summary.",
          },
          schedule: "Every week on Monday at 09:00 (America/Los_Angeles)",
        },
      ],
    });
  });

  it("stores identity ownership before the creator is linked to a user", async () => {
    const context = createContext(testApp(), { linkedUser: false });
    const created = await createTask(testApp(), context);

    const stored = await readScheduledAutomation(created.automation.id);
    expect(stored).toMatchObject({
      creatorIdentityId: `identity:${TEST_TEAM_ID}:U123`,
    });

    // The Slack creator stays the creator when the identity lookup is empty.
    const noIdentity = createContext(testApp(), {
      channelId: "C999",
      users: { resolveActor: async () => undefined },
    });
    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), noIdentity, NO_EVENTS),
        {
          automation_id: created.automation.id,
          instruction: "Creator edit without an identity lookup.",
          outcomes: [],
        },
      ),
    ).resolves.toMatchObject({
      automation: { credential_mode: "system", is_creator: true },
    });
  });

  it("creates clear recurring tasks without a second confirmation", async () => {
    const result = await executeTool(
      createAutomationTool(testApp(), createContext(testApp()), NO_EVENTS),
      {
        instruction:
          "Weekly issue digest: Summarize open scheduler issues and post a concise summary.",
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "weekly",
            time: "09:00",
            weekdays: ["monday"],
            timezone: "America/Los_Angeles",
          },
        },
      },
    );

    expect(result).toMatchObject({
      automation: {
        schedule: "Every week on Monday at 09:00 (America/Los_Angeles)",
        status: "active",
        task: {
          kind: "instruction",
          instruction:
            "Weekly issue digest: Summarize open scheduler issues and post a concise summary.",
        },
      },
    });
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toMatchObject([
      {
        destination: { channelId: "C123" },
        status: "active",
      },
    ]);
  });

  it("returns the existing task when a create tool call is replayed", async () => {
    let nowCalls = 0;
    const context = createContext(testApp(), {
      now: () => Date.parse("2026-05-24T12:00:00.000Z") + nowCalls++ * 1_000,
    });
    const tool = createAutomationTool(testApp(), context, NO_EVENTS);
    const input = {
      instruction: "Post the scheduler reminder.",
      trigger: {
        type: "schedule" as const,
        schedule: {
          kind: "one_off" as const,
          timing: {
            type: "after" as const,
            value: 1,
            unit: "minute" as const,
          },
        },
      },
    };

    const [first, replay] = await Promise.all([
      executeTool(tool, input, { toolCallId: "call-create-1" }),
      executeTool(tool, input, { toolCallId: "call-create-1" }),
    ]);

    expect(replay.automation.id).toBe(first.automation.id);
    expect(replay.automation).toEqual(first.automation);
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toHaveLength(1);
  });

  it("allows separate create calls to make equivalent tasks", async () => {
    const tool = createAutomationTool(
      testApp(),
      createContext(testApp()),
      NO_EVENTS,
    );
    const input = {
      instruction: "Post the reminder.",
      trigger: {
        type: "schedule" as const,
        schedule: {
          kind: "one_off" as const,
          timing: {
            type: "after" as const,
            value: 1,
            unit: "minute" as const,
          },
        },
      },
    };

    const first = await executeTool(tool, input, {
      toolCallId: "call-create-first",
    });
    const second = await executeTool(tool, input, {
      toolCallId: "call-create-second",
    });

    expect(second.automation.id).not.toBe(first.automation.id);
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toHaveLength(2);
  });

  it("does not store Slack ids as creator display identity", async () => {
    const created = (await createTask(
      testApp(),
      createContext(testApp(), {
        actor: {
          platform: "slack",
          teamId: TEST_TEAM_ID,
          userId: "U039RR91S",
          userName: "unknown",
          fullName: "W039RR91S",
        },
      }),
    )) as { automation: { id: string } };

    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toEqual(
      expect.objectContaining({
        createdBy: {
          slackUserId: "U039RR91S",
        },
      }),
    );
  });

  it("rejects synthetic unknown actor ids before creating a task", async () => {
    const rejected = createTask(
      testApp(),
      createContext(testApp(), {
        actor: {
          platform: "slack",
          teamId: TEST_TEAM_ID,
          userId: "unknown",
          userName: "unknown",
          fullName: "unknown",
        },
      }),
    );

    await expect(rejected).rejects.toThrow(ToolInputError);
    await expect(rejected).rejects.toThrow(
      "Automation tools need a Turn that a person started.",
    );
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("rejects an invalid Slack workspace before creating a task", async () => {
    const rejected = executeTool(
      createAutomationTool(
        testApp(),
        createContext(testApp(), { teamId: "D123" }),
        NO_EVENTS,
      ),
      {
        instruction: "Reminder: Remind David to wash his hands.",
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timing: { type: "after", value: 1, unit: "minute" },
          },
        },
        credential_mode: null,
      },
    );

    await expect(rejected).rejects.toThrow(ToolInputError);
    await expect(rejected).rejects.toThrow(
      "This Conversation has no channel or DM that an Automation can deliver to.",
    );
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("rejects invalid scheduled automation routing context at the store boundary", async () => {
    await createTask(testApp());
    const task = (await listScheduledAutomations()).at(0);
    if (!task) {
      throw new Error("Expected scheduled automation to be created");
    }

    await expect(
      saveScheduledAutomation(testApp(), schedulerDb(), {
        ...task,
        id: "sched_bad_destination",
        destination: {
          platform: "slack",
          teamId: "0BADTEAM",
          channelId: "D123",
        },
      }),
    ).rejects.toThrow("Scheduled automation routing context is invalid.");
    await expect(
      readScheduledAutomation("sched_bad_destination"),
    ).resolves.toBe(undefined);

    await expect(
      saveScheduledAutomation(testApp(), schedulerDb(), {
        ...task,
        id: "sched_thread_destination",
        destination: {
          ...task.destination,
          threadTs: "1700000000.000100",
        } as ScheduledAutomation["destination"],
      }),
    ).rejects.toThrow("Scheduled automation routing context is invalid.");

    await expect(
      saveScheduledAutomation(testApp(), schedulerDb(), {
        ...task,
        id: "sched_bad_credentialMode",
        credentialMode: "invalid" as ScheduledAutomation["credentialMode"],
      }),
    ).rejects.toThrow("Scheduled automation routing context is invalid.");
    await expect(
      readScheduledAutomation("sched_bad_credentialMode"),
    ).resolves.toBe(undefined);

    await expect(
      saveScheduledAutomation(testApp(), schedulerDb(), {
        ...task,
        id: "sched_bad_creator",
        createdBy: { slackUserId: "unknown" },
      }),
    ).rejects.toThrow("Scheduled automation routing context is invalid.");
    await expect(readScheduledAutomation("sched_bad_creator")).resolves.toBe(
      undefined,
    );
  });

  it("computes relative one-off runs from the trusted clock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-27T00:24:23.000Z"));

    const result = await executeTool(
      createAutomationTool(
        testApp(),
        createContext(testApp(), {
          channelId: "D123",
          now: () => Date.now(),
          userText: "remind me in 1 minute to wash my hands",
        }),
        NO_EVENTS,
      ),
      {
        instruction: "Wash hands reminder: Remind David to wash his hands.",
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timing: { type: "after", value: 1, unit: "minute" },
          },
        },
      },
    );

    expect(result).toMatchObject({
      automation: {
        next_run_at: "2026-05-27T00:25:23.000Z",
        schedule: "In 1 minute",
        status: "active",
        task: {
          kind: "instruction",
          instruction: "Wash hands reminder: Remind David to wash his hands.",
        },
      },
    });
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toMatchObject([
      {
        conversationAccess: {
          audience: "direct",
          visibility: "private",
        },
        credentialMode: "system",
        destination: { channelId: "D123" },
        nextRunAtMs: Date.parse("2026-05-27T00:25:23.000Z"),
        status: "active",
      },
    ]);
  });

  it("rejects malformed local dates", async () => {
    await expect(
      createTask(testApp(), createContext(testApp()), {
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timing: { type: "at", date: "05/25/2026", time: "09:00" },
          },
        },
      }),
    ).rejects.toThrow("Use a local date in YYYY-MM-DD format.");
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("rejects missing structured schedules with a tool error", async () => {
    await expect(
      createTask(testApp(), createContext(testApp()), {
        trigger: { type: "schedule", schedule: undefined },
      }),
    ).rejects.toThrow("schedule");
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("rejects unsupported recurring frequencies", async () => {
    await expect(
      createTask(testApp(), createContext(testApp()), {
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "hourly",
            time: "09:00",
          },
        },
      }),
    ).rejects.toThrow("Invalid tool arguments: trigger.schedule");
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("rejects removed top-level scheduling fields", async () => {
    await expect(
      createTask(testApp(), createContext(testApp()), {
        nextRunAt: "2026-05-25T16:00:00.000Z",
      }),
    ).rejects.toThrow("Unrecognized key");
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("rejects weekly schedules without weekdays", async () => {
    await expect(
      createTask(testApp(), createContext(testApp()), {
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "weekly",
            time: "09:00",
          },
        },
      }),
    ).rejects.toThrow("Weekly schedules require weekdays.");
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("rejects recurring fields that contradict the selected frequency", async () => {
    await expect(
      createTask(testApp(), createContext(testApp()), {
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "daily",
            time: "09:00",
            weekdays: ["monday"],
          },
        },
      }),
    ).rejects.toThrow("weekdays applies only to weekly schedules.");
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("edits and deletes a task from the same Slack destination", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const taskId = created.automation.id;

    const updated = await executeTool(
      createUpdateAutomationTool(testApp(), context, NO_EVENTS),
      {
        automation_id: taskId,
        instruction:
          "Tuesday scheduler digest: Summarize open scheduler issues.",
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "weekly",
            time: "10:00",
            weekdays: ["tuesday"],
          },
        },
      },
    );
    expect(updated).toMatchObject({
      automation: {
        id: taskId,
        next_run_at: "2026-05-26T17:00:00.000Z",
        task: {
          kind: "instruction",
          instruction:
            "Tuesday scheduler digest: Summarize open scheduler issues.",
        },
        schedule: "Every week on Tuesday at 10:00 (America/Los_Angeles)",
      },
    });
    await expect(readScheduledAutomation(taskId)).resolves.toMatchObject({
      nextRunAtMs: Date.parse("2026-05-26T17:00:00.000Z"),
      schedule: {
        recurrence: {
          frequency: "weekly",
          time: { hour: 10, minute: 0 },
          weekdays: [2],
        },
      },
    });

    const deleted = await executeTool(
      createAgentOperationTool(deleteAutomationOperation, context.runtime),
      {
        automation_id: taskId,
      },
    );
    expect(deleted).not.toHaveProperty("cards");
    expect(deleted).toMatchObject({
      automation_id: taskId,
      deleted: true,
      removedCards: [{ plugin: "junior", key: taskId }],
    });
    expect(deleted).not.toHaveProperty("objectCards");
    // A delete keeps the Automation's Annotation.
    await expect(
      listConversationAnnotations(testApp().sql.db(), context.conversationId!),
    ).resolves.toMatchObject([{ key: taskId, objectType: "automation" }]);

    const listed = await executeTool(
      createAgentOperationTool(searchAutomationsOperation, context.runtime),
      {},
    );
    expect(listed).toMatchObject({ automations: [] });
  });

  it("treats a null update schedule as omitted", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: {
        id: string;
        next_run_at: string;
        task: { instruction: string };
      };
    };

    const updated = await executeTool(
      createUpdateAutomationTool(testApp(), context, NO_EVENTS),
      {
        automation_id: created.automation.id,
        trigger: null,
        instruction: `${created.automation.task.instruction} (edited)`,
      },
    );

    expect(updated).toMatchObject({
      automation: {
        id: created.automation.id,
        next_run_at: created.automation.next_run_at,
        status: "active",
        task: {
          kind: "instruction",
          instruction: `${created.automation.task.instruction} (edited)`,
        },
      },
    });
  });

  it("rejects removed top-level rescheduling fields", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const tool = createUpdateAutomationTool(testApp(), context, NO_EVENTS);

    await expect(
      executeTool(tool, {
        automation_id: created.automation.id,
        nextRunAt: "2026-06-01T16:00:00.000Z",
      }),
    ).rejects.toThrow("Unrecognized key");
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      nextRunAtMs: Date.parse("2026-05-25T16:00:00.000Z"),
    });
  });

  it("rejects edits with an unsupported recurring frequency", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const updateTool = createUpdateAutomationTool(
      testApp(),
      context,
      NO_EVENTS,
    );

    await expect(
      executeTool(updateTool, {
        automation_id: created.automation.id,
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "hourly",
            time: "09:00",
          },
        },
      }),
    ).rejects.toThrow("Invalid tool arguments: trigger.schedule");
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      schedule: {
        description: "Every week on Monday at 09:00 (America/Los_Angeles)",
      },
    });
  });

  it("converts recurring tasks to one-off tasks with a full schedule replacement", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };

    const updated = await executeTool(
      createUpdateAutomationTool(testApp(), context, NO_EVENTS),
      {
        automation_id: created.automation.id,
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timing: { type: "at", date: "2026-06-01", time: "09:00" },
          },
        },
      },
    );

    expect(updated).toMatchObject({
      automation: {
        id: created.automation.id,
        next_run_at: "2026-06-01T16:00:00.000Z",
        recurrence: null,
        schedule: "Once on 2026-06-01 at 09:00 (America/Los_Angeles)",
      },
    });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      schedule: {
        kind: "one_off",
      },
    });
  });

  it("lets anyone in the workspace manage a public-channel task from another channel", async () => {
    const created = (await createTask(testApp(), createContext(testApp()), {
      credential_mode: "creator",
    })) as {
      automation: { id: string };
    };
    const automationId = created.automation.id;
    // The dashboard reads Destination visibility from the directory.
    await testApp().stores.conversations.recordActivity({
      conversationId: "slack:C123:schedule-public",
      destination: {
        platform: "slack",
        teamId: TEST_TEAM_ID,
        channelId: "C123",
      },
      nowMs: Date.now(),
      visibility: "public",
    });
    const creatorElsewhere = createContext(testApp(), { channelId: "C999" });
    const readerElsewhere = createContext(testApp(), {
      channelId: "C999",
      actor: slackActor("U999"),
    });

    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), creatorElsewhere, NO_EVENTS),
        {
          automation_id: automationId,
          trigger: {
            type: "schedule",
            schedule: {
              kind: "recurring",
              frequency: "daily",
              time: "09:00",
              timezone: "America/Los_Angeles",
            },
          },
        },
      ),
    ).resolves.toMatchObject({
      automation: {
        destination: { channel: "C123" },
        schedule: "Every day at 09:00 (America/Los_Angeles)",
      },
    });
    await expect(
      executeTool(
        createAgentOperationTool(
          runAutomationNowOperation,
          creatorElsewhere.runtime,
        ),
        {
          automation_id: automationId,
        },
      ),
    ).resolves.toMatchObject({ automation: { id: automationId } });
    await expect(readScheduledAutomation(automationId)).resolves.toMatchObject({
      runNowAtMs: expect.any(Number),
    });

    // Anyone in the workspace can find and manage a public-channel task.
    await expect(
      executeTool(
        createAgentOperationTool(
          searchAutomationsOperation,
          readerElsewhere.runtime,
        ),
        {
          query: automationId,
        },
      ),
    ).resolves.toMatchObject({
      automations: [{ id: automationId, is_creator: false }],
    });
    // Only the creator can start work with the creator's credentials.
    await expect(
      executeTool(
        createAgentOperationTool(
          runAutomationNowOperation,
          readerElsewhere.runtime,
        ),
        {
          automation_id: automationId,
        },
      ),
    ).rejects.toThrow("Only the creator can resume it or run it now.");
    // A reader can move it to a public channel that they name and that
    // Junior is in. The move drops the creator's credentials.
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({ channelId: "CPRIVATE", isPrivate: true }),
    });
    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), readerElsewhere, NO_EVENTS),
        {
          automation_id: automationId,
          destination: "<#CPRIVATE>",
        },
      ),
    ).rejects.toThrow("Only a public channel can be named as a destination.");
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({ channelId: "CPUBLIC", isMember: false }),
    });
    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), readerElsewhere, NO_EVENTS),
        {
          automation_id: automationId,
          destination: "<#CPUBLIC|security-alerts>",
        },
      ),
    ).rejects.toThrow(
      `${testApp().config.bot.userName} is not in that channel.`,
    );
    queueSlackApiResponse("conversations.info", {
      body: conversationsInfoOk({ channelId: "CPUBLIC", isMember: true }),
    });
    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), readerElsewhere, NO_EVENTS),
        {
          automation_id: automationId,
          destination: "<#CPUBLIC|security-alerts>",
        },
      ),
    ).resolves.toMatchObject({
      automation: {
        credential_mode: "system",
        destination: { channel: "CPUBLIC" },
        conversation_access: { audience: "channel", visibility: "public" },
      },
    });
    expect(getCapturedSlackApiCalls("conversations.join")).toEqual([]);
    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), readerElsewhere, NO_EVENTS),
        {
          automation_id: automationId,
          instruction: "Team digest: Summarize open scheduler issues.",
        },
      ),
    ).resolves.toMatchObject({
      automation: {
        credential_mode: "system",
        task: {
          kind: "instruction",
          instruction: "Team digest: Summarize open scheduler issues.",
        },
      },
    });
    for (const status of ["paused", "active"] as const) {
      await expect(
        executeTool(
          createUpdateAutomationTool(testApp(), readerElsewhere, NO_EVENTS),
          {
            automation_id: automationId,
            status,
          },
        ),
      ).resolves.toMatchObject({ automation: { status } });
    }
    await expect(
      executeTool(
        createAgentOperationTool(
          runAutomationNowOperation,
          readerElsewhere.runtime,
        ),
        {
          automation_id: automationId,
        },
      ),
    ).resolves.toMatchObject({ automation: { id: automationId } });
    await expect(
      executeTool(
        createAgentOperationTool(
          deleteAutomationOperation,
          readerElsewhere.runtime,
        ),
        {
          automation_id: automationId,
        },
      ),
    ).resolves.toMatchObject({
      automation_id: automationId,
      deleted: true,
    });
  });

  it("binds tasks to the raw conversation channel, not the assistant context channel", async () => {
    // The scheduler receives an active Source built from the raw conversation
    // channel by runtime wiring. Management works from any context with the
    // same source conversation.
    //
    // In practice: a DM opened via Slack’s “Ask Junior” panel from #js-alerts
    // has getPluginTools build source.channelId = DDM rather than using
    // the outbound assistant-context channel. Both creation and management
    // from that DM use DDM, so the stored task destination never drifts.
    const dmCtx = createContext(testApp(), { channelId: "DDM" });
    const created = (await createTask(testApp(), dmCtx)) as {
      automation: { id: string };
    };
    const taskId = created.automation.id;

    // Task is bound to the DM channel, not any assistant source channel.
    await expect(readScheduledAutomation(taskId)).resolves.toMatchObject({
      destination: { channelId: "DDM" },
    });

    // Any context that resolves to the same DM channel can list and manage.
    const listed = await executeTool(
      createAgentOperationTool(
        searchAutomationsOperation,
        createContext(testApp(), { channelId: "DDM" }).runtime,
      ),
      {},
    );
    expect(listed).toMatchObject({
      automations: [{ id: taskId }],
    });

    const deleted = await executeTool(
      createAgentOperationTool(
        deleteAutomationOperation,
        createContext(testApp(), { channelId: "DDM" }).runtime,
      ),
      { automation_id: taskId },
    );
    expect(deleted).toMatchObject({
      automation_id: taskId,
      deleted: true,
    });
  });

  it("keeps private tasks to their channel and their creator", async () => {
    // A task created in Alice’s DM cannot be managed by Bob from Bob’s DM.
    const created = (await createTask(
      testApp(),
      createContext(testApp(), { channelId: "DALICE" }),
    )) as { automation: { id: string } };
    const bob = createContext(testApp(), {
      channelId: "DBOB",
      actor: slackActor("U999"),
    });
    const noAccess = "Automation was not found.";

    await expect(
      executeTool(createUpdateAutomationTool(testApp(), bob, NO_EVENTS), {
        automation_id: created.automation.id,
        instruction: "Wrong channel edit.",
      }),
    ).rejects.toThrow(noAccess);
    await expect(
      executeTool(
        createAgentOperationTool(deleteAutomationOperation, bob.runtime),
        {
          automation_id: created.automation.id,
        },
      ),
    ).rejects.toThrow(noAccess);
    await expect(
      executeTool(
        createAgentOperationTool(
          deleteAutomationOperation,
          createContext(testApp(), { channelId: "DBOB" }).runtime,
        ),
        { automation_id: created.automation.id },
      ),
    ).resolves.toMatchObject({ deleted: true });
  });

  it("allows another actor to manage tasks in the same Slack destination", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const otherActor = createContext(testApp(), {
      actor: {
        platform: "slack",
        teamId: TEST_TEAM_ID,
        userId: "U999",
        userName: "alice",
        fullName: "Alice Reviewer",
      },
    });

    // This channel is not public, so only the creator can move the task.
    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), otherActor, NO_EVENTS),
        {
          automation_id: created.automation.id,
          destination: "<#CPUBLIC>",
        },
      ),
    ).rejects.toThrow(
      "Only the creator can move an automation out of a private channel or DM.",
    );
    // Another actor can change where results go. The change drops the
    // creator's credentials.
    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), otherActor, NO_EVENTS),
        {
          automation_id: created.automation.id,
          outcomes: [
            { action: "send_message", destination: "current_conversation" },
          ],
        },
      ),
    ).resolves.toMatchObject({
      automation: {
        credential_mode: "system",
        outcomes: [
          { action: "send_message", destination: { channel: "C123" } },
        ],
      },
    });

    const updated = await executeTool(
      createUpdateAutomationTool(testApp(), otherActor, NO_EVENTS),
      {
        automation_id: created.automation.id,
        instruction: "Team-owned digest: Summarize open scheduler issues.",
      },
    );
    const deleted = await executeTool(
      createAgentOperationTool(deleteAutomationOperation, otherActor.runtime),
      {
        automation_id: created.automation.id,
      },
    );

    expect(updated).toMatchObject({
      automation: {
        id: created.automation.id,
        task: {
          kind: "instruction",
          instruction: "Team-owned digest: Summarize open scheduler issues.",
        },
      },
    });
    expect(deleted).toMatchObject({
      automation_id: created.automation.id,
      deleted: true,
    });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      status: "deleted",
      executionActor: {
        platform: "system",
        name: "scheduled-automation",
      },
      task: {
        kind: "instruction",
        instruction: "Team-owned digest: Summarize open scheduler issues.",
      },
    });
  });

  it("stores system credential mode by default in channels", async () => {
    const created = await createTask(testApp(), createContext(testApp()));

    expect(created).toMatchObject({
      automation: { credential_mode: "system" },
    });
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toMatchObject([
      {
        createdBy: { slackUserId: "U123" },
        credentialMode: "system",
        destination: { channelId: "C123" },
      },
    ]);
  });

  it("accepts explicit creator credential mode when creating a task", async () => {
    const context = createContext(testApp());
    const tool = createAutomationTool(testApp(), context, NO_EVENTS);
    const input = {
      instruction: "Weekly issue digest: Summarize open scheduler issues.",
      trigger: {
        type: "schedule" as const,
        schedule: {
          kind: "recurring" as const,
          frequency: "weekly" as const,
          time: "09:00",
          weekdays: ["monday" as const],
          timezone: "America/Los_Angeles",
        },
      },
      credential_mode: "creator" as const,
    };

    expect(tool.prepareArguments?.(input)).toHaveProperty(
      "credential_mode",
      "creator",
    );
    expect(
      tool.prepareArguments?.({ ...input, credential_mode: null }),
    ).not.toHaveProperty("credential_mode");
    expect(
      tool.prepareArguments?.({ ...input, credential_mode: "system" }),
    ).toHaveProperty("credential_mode", "system");
    const created = await executeTool(tool, input);

    expect(created).toMatchObject({
      automation: { credential_mode: "creator" },
    });
  });

  it("keeps creator credentials to runs the creator authorized", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context, {
      credential_mode: "creator",
    })) as {
      automation: { id: string };
    };
    const automationId = created.automation.id;
    const otherActor = createContext(testApp(), { actor: slackActor("U999") });

    await executeTool(
      createUpdateAutomationTool(testApp(), otherActor, NO_EVENTS),
      {
        automation_id: automationId,
        instruction:
          "Weekly issue digest: Summarize open scheduler issues and post a concise summary.",
      },
    );
    await expect(readScheduledAutomation(automationId)).resolves.toMatchObject({
      credentialMode: "creator",
    });
    await expect(
      executeTool(
        createAgentOperationTool(runAutomationNowOperation, otherActor.runtime),
        {
          automation_id: automationId,
        },
      ),
    ).rejects.toThrow(
      "This scheduled automation uses its creator's credentials. Only the creator can resume it or run it now.",
    );

    // A new Schedule changes when the creator's accounts run.
    await executeTool(
      createUpdateAutomationTool(testApp(), otherActor, NO_EVENTS),
      {
        automation_id: automationId,
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "weekly",
            time: "09:00",
            weekdays: ["tuesday"],
            timezone: "America/Los_Angeles",
          },
        },
      },
    );
    await expect(readScheduledAutomation(automationId)).resolves.toMatchObject({
      credentialMode: "system",
    });
    await expect(
      executeTool(
        createAgentOperationTool(runAutomationNowOperation, otherActor.runtime),
        {
          automation_id: automationId,
        },
      ),
    ).resolves.toMatchObject({ automation: { id: automationId } });
    await expect(readScheduledAutomation(automationId)).resolves.toMatchObject({
      credentialMode: "system",
      runNowAtMs: expect.any(Number),
    });
  });

  it("updates credential availability and allows only the creator to enable it", async () => {
    const context = createContext(testApp());
    const created = await createTask(testApp(), context, {
      credential_mode: "creator",
    });
    expect(created).toMatchObject({
      automation: { credential_mode: "creator" },
    });
    const taskId = (created as { automation: { id: string } }).automation.id;
    const original = await readScheduledAutomation(taskId);
    if (!original) {
      throw new Error("Expected scheduled automation to exist");
    }
    const otherActor = createContext(testApp(), {
      actor: {
        platform: "slack",
        teamId: TEST_TEAM_ID,
        userId: "U999",
      },
    });

    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), otherActor, NO_EVENTS),
        {
          automation_id: taskId,
          credential_mode: "system",
        },
      ),
    ).resolves.toMatchObject({
      automation: { credential_mode: "system" },
    });
    await expect(readScheduledAutomation(taskId)).resolves.toMatchObject({
      credentialMode: "system",
      destination: original.destination,
      nextRunAtMs: original.nextRunAtMs,
      schedule: original.schedule,
      status: original.status,
      task: original.task,
    });

    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), otherActor, NO_EVENTS),
        {
          automation_id: taskId,
          credential_mode: "creator",
        },
      ),
    ).rejects.toThrow(
      "Only the scheduled automation creator can enable creator credential use.",
    );

    await expect(
      executeTool(createUpdateAutomationTool(testApp(), context, NO_EVENTS), {
        automation_id: taskId,
        credential_mode: "creator",
      }),
    ).resolves.toMatchObject({
      automation: { credential_mode: "creator" },
    });
  });

  it("rejects creator identity from another Slack workspace", async () => {
    await expect(
      createTask(
        testApp(),
        createContext(testApp(), {
          actor: {
            platform: "slack",
            teamId: "TOTHER",
            userId: "U123",
          },
        }),
      ),
    ).rejects.toThrow("Automation tools need a Turn that a person started.");
  });

  it("makes creator credentials available in private group conversations", async () => {
    const result = await createTask(
      testApp(),
      createContext(testApp(), { channelId: "G123" }),
      {
        credential_mode: "creator",
      },
    );

    expect(result).toMatchObject({
      automation: {
        conversation_access: {
          audience: "group",
          visibility: "private",
        },
        credential_mode: "creator",
      },
    });
    const tasks = await listScheduledAutomationsForTeam(TEST_TEAM_ID);
    expect(tasks).toMatchObject([
      {
        conversationAccess: {
          audience: "group",
          visibility: "private",
        },
        destination: { channelId: "G123" },
      },
    ]);
    expect(tasks[0]?.credentialMode).toBe("creator");
  });

  it("stores the canonical channel of a Slack channel reference", async () => {
    const context = createContext(testApp(), {
      channelId: "D123",
      source: {
        ...createSlackSource({
          teamId: TEST_TEAM_ID,
          channelId: "D123",
          visibility: "private",
        }),
        channelId: "slack:D123:1700000000.000",
      },
    });
    await createTask(testApp(), context, {
      trigger: {
        type: "schedule",
        schedule: {
          kind: "one_off",
          timing: { type: "after", value: 1, unit: "minute" },
        },
      },
    });
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toMatchObject([{ destination: { channelId: "D123" } }]);
  });

  it("stores canonical Slack destinations directly", async () => {
    const result = await createTask(
      testApp(),
      createContext(testApp(), { channelId: "D123" }),
      {
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timing: { type: "after", value: 1, unit: "minute" },
          },
        },
      },
    );

    expect(result).toMatchObject({
      automation: {
        conversation_access: {
          audience: "direct",
          visibility: "private",
        },
      },
    });
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toMatchObject([
      {
        destination: { channelId: "D123" },
      },
    ]);
  });

  it("uses the creator's Slack timezone and saves it on the user", async () => {
    queueSlackTimezone("UNEWYORK", "America/New_York");
    await insertUser("UNEWYORK", "Europe/Vienna");

    const created = await createTask(
      testApp(),
      createContext(testApp(), { actor: slackActor("UNEWYORK") }),
      {
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timezone: null,
            timing: { type: "at", date: "2026-05-26", time: "09:00" },
          },
        },
      },
    );

    expect(created).toMatchObject({
      automation: {
        next_run_at: "2026-05-26T13:00:00.000Z",
        recurrence: null,
        timezone: "America/New_York",
      },
    });
    await expect(
      readUserTimezone(schedulerDb(), "user:UNEWYORK"),
    ).resolves.toBe("America/New_York");
  });

  it("uses the saved user timezone when Slack has no valid timezone", async () => {
    queueSlackTimezone("UVIENNA", "Not/AZone");
    await insertUser("UVIENNA", "Europe/Vienna");

    const created = await createTask(
      testApp(),
      createContext(testApp(), { actor: slackActor("UVIENNA") }),
      {
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timing: { type: "at", date: "2026-05-26", time: "09:00" },
          },
        },
      },
    );

    expect(created).toMatchObject({
      automation: {
        next_run_at: "2026-05-26T07:00:00.000Z",
        timezone: "Europe/Vienna",
      },
    });
    await expect(readUserTimezone(schedulerDb(), "user:UVIENNA")).resolves.toBe(
      "Europe/Vienna",
    );
  });

  it("uses JUNIOR_TIMEZONE when the creator has no timezone", async () => {
    const configured = useConfig(testApp(), {
      deployment: { timezone: "America/New_York" },
    });
    queueSlackTimezone("UNOZONE", "");

    const created = await createTask(
      configured,
      createContext(configured, {
        actor: slackActor("UNOZONE"),
        linkedUser: false,
      }),
      {
        trigger: {
          type: "schedule",
          schedule: {
            kind: "one_off",
            timing: { type: "at", date: "2026-05-26", time: "09:00" },
          },
        },
      },
    );

    expect(created).toMatchObject({
      automation: {
        next_run_at: "2026-05-26T13:00:00.000Z",
        recurrence: null,
        timezone: "America/New_York",
      },
    });
  });

  it("rejects invalid default timezones", async () => {
    const configured = useConfig(testApp(), {
      deployment: { timezone: "not/a-zone" },
    });
    queueSlackTimezone("UBADDEFAULT", "");

    await expect(
      createTask(
        configured,
        createContext(configured, { actor: slackActor("UBADDEFAULT") }),
        {
          trigger: {
            type: "schedule",
            schedule: {
              kind: "one_off",
              timing: { type: "after", value: 1, unit: "minute" },
            },
          },
        },
      ),
    ).rejects.toThrow("timezone must be a valid IANA time zone.");
    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("preserves a recurring task calendar anchor on content-only edits", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const task = await readScheduledAutomation(created.automation.id);
    expect(task?.schedule.recurrence).toMatchObject({
      interval: 1,
      startDate: "2026-05-25",
    });
    await saveScheduledAutomation(testApp(), schedulerDb(), {
      ...task!,
      nextRunAtMs: Date.parse("2026-06-08T16:00:00.000Z"),
      updatedAtMs: Date.parse("2026-05-26T16:00:00.000Z"),
    });

    const updated = await executeTool(
      createUpdateAutomationTool(testApp(), context, NO_EVENTS),
      {
        automation_id: created.automation.id,
        instruction: "Renamed issue digest: Summarize open scheduler issues.",
      },
    );

    expect(updated).toMatchObject({
      automation: {
        task: {
          kind: "instruction",
          instruction: "Renamed issue digest: Summarize open scheduler issues.",
        },
      },
    });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      nextRunAtMs: Date.parse("2026-06-08T16:00:00.000Z"),
      schedule: {
        recurrence: {
          interval: 1,
          startDate: "2026-05-25",
        },
      },
    });
  });

  it("clears stale block reasons when resuming a task", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const task = await readScheduledAutomation(created.automation.id);
    expect(task).toBeDefined();
    await saveScheduledAutomation(testApp(), schedulerDb(), {
      ...task!,
      status: "blocked",
      statusReason: "Missing GitHub credentials.",
      updatedAtMs: Date.parse("2026-05-25T16:01:00.000Z"),
    });

    const updated = await executeTool(
      createUpdateAutomationTool(testApp(), context, NO_EVENTS),
      {
        automation_id: created.automation.id,
        status: "active",
      },
    );

    expect(updated).toMatchObject({
      automation: {
        id: created.automation.id,
        status: "active",
      },
    });
    const resumed = await readScheduledAutomation(created.automation.id);
    expect(resumed).toMatchObject({
      status: "active",
    });
    expect(resumed?.statusReason).toBeUndefined();
  });

  it("marks an active task due immediately without changing its scheduled next run", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const task = await readScheduledAutomation(created.automation.id);
    expect(task).toBeDefined();
    const scheduledNextRunAtMs = Date.parse("2026-06-01T16:00:00.000Z");
    await saveScheduledAutomation(testApp(), schedulerDb(), {
      ...task!,
      nextRunAtMs: scheduledNextRunAtMs,
      updatedAtMs: Date.parse("2026-05-25T16:01:00.000Z"),
    });

    const beforeMs = Date.now();
    const result = await executeTool(
      createAgentOperationTool(runAutomationNowOperation, context.runtime),
      {
        automation_id: created.automation.id,
      },
    );
    const afterMs = Date.now();

    expect(result).toMatchObject({
      automation: {
        id: created.automation.id,
        status: "active",
      },
    });
    const due = await readScheduledAutomation(created.automation.id);
    expect(due).toMatchObject({
      status: "active",
      nextRunAtMs: scheduledNextRunAtMs,
      destination: {
        teamId: context.destination?.teamId,
        channelId: context.destination?.channelId,
      },
      createdBy: {
        slackUserId: context.actor?.userId,
      },
    });
    expect(due?.statusReason).toBeUndefined();
    expect(due?.runNowAtMs).toBeGreaterThanOrEqual(beforeMs);
    expect(due?.runNowAtMs).toBeLessThanOrEqual(afterMs);

    await expect(
      claimDueScheduledRun(testApp(), schedulerDb(), { nowMs: afterMs }),
    ).resolves.toMatchObject({
      taskId: created.automation.id,
      scheduledForMs: due?.runNowAtMs,
      status: "pending",
    });
  });

  it("does not run-now a blocked task", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const task = await readScheduledAutomation(created.automation.id);
    expect(task).toBeDefined();
    await saveScheduledAutomation(testApp(), schedulerDb(), {
      ...task!,
      status: "blocked",
      statusReason: "Blocked until credentials are available.",
      updatedAtMs: Date.parse("2026-05-25T16:01:00.000Z"),
    });

    await expect(
      executeTool(
        createAgentOperationTool(runAutomationNowOperation, context.runtime),
        {
          automation_id: created.automation.id,
        },
      ),
    ).rejects.toThrow(
      "Scheduled automation must be active before it can be run now.",
    );
    const blocked = await readScheduledAutomation(created.automation.id);
    expect(blocked).toMatchObject({
      status: "blocked",
      statusReason: "Blocked until credentials are available.",
    });
    expect(blocked?.runNowAtMs).toBeUndefined();
  });

  it("removes deleted tasks from scheduler listings", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };

    await executeTool(
      createAgentOperationTool(deleteAutomationOperation, context.runtime),
      {
        automation_id: created.automation.id,
      },
    );

    await expect(
      listScheduledAutomationsForTeam(TEST_TEAM_ID),
    ).resolves.toEqual([]);
  });

  it("claims due runs idempotently", async () => {
    const context = createContext(testApp());
    const created = (await createTask(testApp(), context)) as {
      automation: { id: string };
    };
    const task = await readScheduledAutomation(created.automation.id);
    expect(task).toBeDefined();
    await saveScheduledAutomation(testApp(), schedulerDb(), {
      ...task!,
      nextRunAtMs: 1000,
      updatedAtMs: 1000,
    });

    const first = await claimDueScheduledRun(testApp(), schedulerDb(), {
      nowMs: 2000,
    });
    const second = await claimDueScheduledRun(testApp(), schedulerDb(), {
      nowMs: 2000,
    });

    expect(first).toMatchObject({
      taskId: created.automation.id,
      scheduledForMs: 1000,
      status: "pending",
    });
    expect(second).toBeUndefined();

    // A finished run whose advance was not saved must not stop the task.
    await markScheduledRunFailed(testApp(), schedulerDb(), {
      completedAtMs: 2000,
      errorMessage: "Dispatch failed.",
      runId: first!.id,
    });
    await claimDueScheduledRun(testApp(), schedulerDb(), { nowMs: 3000 });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({ lastRunAtMs: 1000, status: "active" });
  });

  it("searches the requester's tasks and the active conversation", async () => {
    const creator = createContext(testApp(), { channelId: "CSOURCE" });
    const otherChannel = createContext(testApp(), { channelId: "COTHER" });
    const otherActor = createContext(testApp(), {
      channelId: "CSOURCE",
      actor: {
        platform: "slack",
        teamId: TEST_TEAM_ID,
        userId: "U999",
        userName: "bob",
        fullName: "Bob Example",
      },
    });

    const mine = (await createTask(testApp(), creator, {
      instruction: "Weekly planning reminder: post the agenda here.",
    })) as { automation: { id: string } };
    await createTask(testApp(), otherChannel, {
      instruction: "Weekly planning reminder: post the agenda here.",
    });
    const theirs = (await createTask(testApp(), otherActor, {
      instruction: "Someone else's planning reminder.",
    })) as { automation: { id: string } };

    const ids = (result: { automations: Array<{ id: string }> }) =>
      result.automations.map((task) => task.id).sort();
    // By default, search finds the requester's tasks and every task here.
    const all = await executeTool(
      createAgentOperationTool(searchAutomationsOperation, creator.runtime),
      {},
    );
    expect(ids(all)).toHaveLength(3);
    expect(all).toMatchObject({ truncated: false });
    const here = await executeTool(
      createAgentOperationTool(searchAutomationsOperation, creator.runtime),
      { scope: "current_conversation" },
    );
    expect(ids(here)).toEqual(
      [mine.automation.id, theirs.automation.id].sort(),
    );
    const own = await executeTool(
      createAgentOperationTool(searchAutomationsOperation, otherActor.runtime),
      { scope: "mine" },
    );
    expect(ids(own)).toEqual([theirs.automation.id]);

    const found = await executeTool(
      createAgentOperationTool(
        searchAutomationsOperation,
        createContext(testApp(), { channelId: "CTARGET" }).runtime,
      ),
      {
        destination: `${TEST_TEAM_ID}:CSOURCE`,
        query: "planning reminder",
      },
    );

    expect(found).toMatchObject({
      automations: [
        {
          id: mine.automation.id,
          destination: { channel: "CSOURCE" },
          task: {
            kind: "instruction",
            instruction: "Weekly planning reminder: post the agenda here.",
          },
        },
      ],
      truncated: false,
    });

    // An ID or dashboard URL finds the requester's task from any conversation.
    for (const query of [
      mine.automation.id,
      `https://junior.example/automations/${mine.automation.id}`,
    ]) {
      const byId = await executeTool(
        createAgentOperationTool(
          searchAutomationsOperation,
          createContext(testApp(), { channelId: "CTARGET" }).runtime,
        ),
        { query },
      );
      expect(ids(byId)).toEqual([mine.automation.id]);
    }
  });

  it("moves a creator-owned task to the current conversation", async () => {
    const source = createContext(testApp(), {
      channelId: "CSOURCE",
      source: createSlackSource({
        teamId: TEST_TEAM_ID,
        channelId: "CSOURCE",
        threadTs: "1700000000.000100",
        visibility: "public",
      }),
    });
    const created = (await createTask(testApp(), source, {
      instruction: "Weekly planning reminder: post the agenda here.",
    })) as {
      automation: {
        id: string;
        next_run_at: string | null;
        schedule: string;
        credential_mode: string;
      };
    };
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      destination: { channelId: "CSOURCE" },
      outcomes: [],
    });
    await executeTool(
      createUpdateAutomationTool(testApp(), source, NO_EVENTS),
      {
        automation_id: created.automation.id,
        outcomes: [
          {
            action: "send_message",
            destination: "current_conversation",
          },
        ],
      },
    );

    const publicTarget = createContext(testApp(), {
      channelId: "CTARGET",
      source: createSlackSource({
        teamId: TEST_TEAM_ID,
        channelId: "CTARGET",
        threadTs: "1700000000.000200",
        visibility: "public",
      }),
    });
    const movedPublic = await executeTool(
      createUpdateAutomationTool(testApp(), publicTarget, NO_EVENTS),
      {
        automation_id: created.automation.id,
        destination: "current_conversation",
      },
    );
    expect(movedPublic).toMatchObject({
      automation: {
        id: created.automation.id,
        task: {
          kind: "instruction",
          instruction: "Weekly planning reminder: post the agenda here.",
        },
        schedule: created.automation.schedule,
        next_run_at: created.automation.next_run_at,
        credential_mode: "system",
        destination: { channel: "CTARGET" },
        conversation_access: {
          audience: "channel",
          visibility: "public",
        },
      },
    });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      destination: { channelId: "CTARGET" },
      outcomes: [{ destination: { channelId: "CTARGET" } }],
    });

    await expect(
      executeTool(
        createAgentOperationTool(searchAutomationsOperation, source.runtime),
        {
          scope: "current_conversation",
        },
      ),
    ).resolves.toMatchObject({ automations: [] });
    await expect(
      executeTool(
        createAgentOperationTool(
          searchAutomationsOperation,
          publicTarget.runtime,
        ),
        {
          scope: "current_conversation",
        },
      ),
    ).resolves.toMatchObject({
      automations: [{ id: created.automation.id }],
    });

    const privateTarget = createContext(testApp(), { channelId: "GPRIVATE" });
    const movedPrivate = await executeTool(
      createUpdateAutomationTool(testApp(), privateTarget, NO_EVENTS),
      {
        automation_id: created.automation.id,
        destination: "current_conversation",
      },
    );
    expect(movedPrivate).toMatchObject({
      automation: {
        id: created.automation.id,
        destination: { channel: "GPRIVATE" },
        conversation_access: {
          audience: "group",
          visibility: "private",
        },
        credential_mode: "system",
        next_run_at: created.automation.next_run_at,
      },
    });
    // The private target's context carries no thread; the move clears it.
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      destination: { channelId: "GPRIVATE" },
      outcomes: [{ destination: { channelId: "GPRIVATE" } }],
    });
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.not.toHaveProperty("destination.threadTs");
    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.not.toHaveProperty("outcomes.0.destination.threadTs");

    // Replaying a destination update that already landed is a no-op success.
    await expect(
      executeTool(
        createUpdateAutomationTool(testApp(), privateTarget, NO_EVENTS),
        {
          automation_id: created.automation.id,
          destination: "current_conversation",
        },
      ),
    ).resolves.toMatchObject({
      automation: {
        id: created.automation.id,
        destination: { channel: "GPRIVATE" },
      },
    });
  });

  it("rejects unauthorized and cross-workspace moves, and moves during a run", async () => {
    const source = createContext(testApp(), { channelId: "CSOURCE" });
    const created = (await createTask(testApp(), source)) as {
      automation: { id: string };
    };
    const otherActor = createContext(testApp(), {
      channelId: "CTARGET",
      actor: {
        platform: "slack",
        teamId: TEST_TEAM_ID,
        userId: "U999",
        userName: "bob",
        fullName: "Bob Example",
      },
    });

    // The source channel is not public, so others cannot find the task.
    for (const context of [
      otherActor,
      createContext(testApp(), { channelId: "CTARGET", teamId: "TOTHER" }),
    ]) {
      await expect(
        executeTool(createUpdateAutomationTool(testApp(), context, NO_EVENTS), {
          automation_id: created.automation.id,
          destination: "current_conversation",
        }),
      ).rejects.toThrow("Automation was not found.");
    }

    const task = await readScheduledAutomation(created.automation.id);
    expect(task).toBeDefined();
    await saveScheduledAutomation(testApp(), schedulerDb(), {
      ...task!,
      nextRunAtMs: 1000,
      updatedAtMs: 1000,
    });
    await expect(
      claimDueScheduledRun(testApp(), schedulerDb(), { nowMs: 2000 }),
    ).resolves.toMatchObject({
      taskId: created.automation.id,
      status: "pending",
    });

    // A run that started keeps the Destination it was dispatched with. The

    // move sets where later runs post.
    await executeTool(
      createUpdateAutomationTool(
        testApp(),
        createContext(testApp(), { channelId: "CTARGET" }),
        NO_EVENTS,
      ),
      {
        automation_id: created.automation.id,
        destination: "current_conversation",
      },
    );

    await expect(
      readScheduledAutomation(created.automation.id),
    ).resolves.toMatchObject({
      destination: { channelId: "CTARGET" },
    });
  });
});

describe("Scheduled automation tool wiring via createTools", () => {
  it("scheduler tools bind to the runtime-owned source", async () => {
    // Verifies that real getPluginTools wiring passes Source through to
    // the scheduler, which stores it as the task destination.
    const configured = createTestAppContext();
    const fixture = await useSchedulerSqlPlugin(configured);
    try {
      const TEAM_ID = `TWIRING${Date.now()}`;
      const identity = {
        id: `identity:${TEAM_ID}:U123`,
        provider: "slack",
        providerSubjectId: "U123",
        providerTenantId: TEAM_ID,
      };
      const user = {
        email: "alice@example.com",
        id: "user:alice",
        identities: [identity],
      };
      const resolveActorIdentity = vi.fn(async () => {
        await storeSlackIdentity(configured, TEAM_ID, "U123");
        return { identity, user };
      });
      const tools = createTools(
        [],
        {},
        {
          app: configured,
          turnTools: rootTurnTools,
          conversationId: `slack:DDM:1700000000.100000`,
          source: createSlackSource({
            teamId: TEAM_ID,
            channelId: "DDM",

            visibility: "private",
          }),
          destination: {
            platform: "slack",
            teamId: TEAM_ID,
            channelId: "DDM",
          },
          actor: {
            platform: "slack",
            teamId: TEAM_ID,
            userId: "U123",
            userName: "alice",
            fullName: "Alice",
          },
          egress: {
            async fetch() {
              return new Response("ok");
            },
          },
          resolveActorIdentity,
          workspace: {} as Parameters<typeof getPluginTools>[0]["workspace"],
        },
        { toolState: createToolState() },
      );

      expect(tools).toHaveProperty("createAutomation");
      expect(resolveActorIdentity).not.toHaveBeenCalled();

      // Create a task through the real wired tool.
      const result = await executeRegisteredTool<{
        automation: { id: string };
      }>(tools["createAutomation"]!, {
        instruction: "Wiring test: post a weekly digest.",
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "weekly",
            time: "09:00",
            weekdays: ["monday"],
            start_date: "2026-06-09",
            timezone: "America/Los_Angeles",
          },
        },
      });

      expect(resolveActorIdentity).toHaveBeenCalledOnce();
      const taskId = result.automation.id;

      // Task destination must be the raw DM channel, NOT the assistant context.
      const stored = await readStoredTask(fixture.sql.db(), taskId);
      expect(stored).toMatchObject({
        destination: { channelId: "DDM", teamId: TEAM_ID },
        conversationAccess: { audience: "direct", visibility: "private" },
      });
      expect(stored?.credentialMode).toBe("system");
    } finally {
      await fixture.close();
      vi.restoreAllMocks();
    }
  });

  it("manages automations from dashboard Conversations", async () => {
    const fixture = await useSchedulerSqlPlugin(testApp());
    try {
      const TEAM_ID = `TWEB${Date.now()}`;
      const slackIdentity = await storeSlackIdentity(
        testApp(),
        TEAM_ID,
        "U123",
      );
      const user = {
        email: "alice@example.com",
        id: "user:alice",
        identities: [
          {
            id: "identity:junior:alice",
            provider: "junior",
            providerSubjectId: "alice@example.com",
          },
          slackIdentity,
        ],
      };
      const webTurn = (
        conversationId: string,
        visibility: "public" | "private" = "public",
      ) => ({
        conversationId,
        source: createWebSource(conversationId, visibility),
        actor: {
          platform: "web" as const,
          userId: "alice@example.com",
          email: "alice@example.com",
          fullName: "Alice",
        },
        egress: {
          async fetch() {
            return new Response("ok");
          },
        },
        resolveActorIdentity: async () => ({
          identity: user.identities[0]!,
          user,
        }),
        workspace: {} as Parameters<typeof getPluginTools>[0]["workspace"],
      });
      // A dashboard Turn in a Conversation with a Slack Location delivers to
      // that channel. The creator is the person's linked Slack account there.
      const located = createTools(
        [],
        {},
        {
          app: testApp(),
          turnTools: rootTurnTools,
          ...webTurn("slack:DDM:1700000000.100000"),
          location: {
            id: `location:${TEAM_ID}:C123`,
            provider: "slack",
            teamId: TEAM_ID,
            channelId: "C123",
            threadTs: "1700000000.100000",
          },
          destination: {
            platform: "slack",
            teamId: TEAM_ID,
            channelId: "C123",
          },
        },
        { toolState: createToolState() },
      );
      expect(located["createAutomation"]?.disabledReason).toBeUndefined();
      const created = await executeRegisteredTool<{
        automation: { id: string; is_creator: boolean };
      }>(located["createAutomation"]!, {
        instruction: "Post the weekly digest.",
        trigger: {
          type: "schedule",
          schedule: {
            kind: "recurring",
            frequency: "weekly",
            time: "09:00",
            weekdays: ["monday"],
            timezone: "America/Los_Angeles",
          },
        },
      });
      expect(created.automation.is_creator).toBe(true);
      await expect(
        readStoredTask(fixture.sql.db(), created.automation.id),
      ).resolves.toMatchObject({
        createdBy: { slackUserId: "U123", fullName: "Alice" },
        creatorIdentityId: slackIdentity.id,
        destination: { teamId: TEAM_ID, channelId: "C123" },
      });

      // A dashboard Conversation with no Location can find and manage it.
      const conversationId = "test:schedule-cards";
      const unlocated = createTools(
        [],
        {},
        {
          app: testApp(),
          turnTools: rootTurnTools,
          ...webTurn(conversationId, "private"),
          destination: { platform: "local", conversationId },
        },
        { toolState: createToolState() },
      );
      await expect(
        executeRegisteredTool(unlocated["searchAutomations"]!, {
          scope: "mine",
        }),
      ).resolves.toMatchObject({
        automations: [{ id: created.automation.id, is_creator: true }],
      });
      await expect(
        executeRegisteredTool(unlocated["updateAutomation"]!, {
          automation_id: created.automation.id,
          title: "Weekly digest",
        }),
      ).resolves.toMatchObject({
        automation: { title: "Weekly digest", credential_mode: "system" },
      });
      await expect(
        executeRegisteredTool(unlocated["updateAutomation"]!, {
          automation_id: created.automation.id,
          destination: "<#CPUBLIC>",
        }),
      ).rejects.toThrow("Move an automation from a Slack channel or DM");

      // A new one never delivers to the web Conversation. It needs a public
      // Slack channel in the person's workspace, not a DM or private channel.
      const createFromWeb = (destination?: string) =>
        executeRegisteredTool<{
          automation: { id: string; is_creator: boolean };
        }>(unlocated["createAutomation"]!, {
          instruction: "Post another digest.",
          trigger: {
            type: "schedule",
            schedule: {
              kind: "one_off",
              timing: { type: "after", value: 1, unit: "hour" },
            },
          },
          outcomes: [
            { action: "send_message", destination: "current_conversation" },
          ],
          ...(destination ? { destination } : undefined),
        });
      await expect(createFromWeb()).rejects.toThrow(
        "This Conversation has no channel or DM that an Automation can deliver to.",
      );
      // Web Turns bind no workspace token, so the channel must be in the
      // workspace of Junior's bot token.
      queueSlackApiResponse("auth.test", {
        body: authTestOk({ teamId: TEAM_ID }),
      });
      await expect(createFromWeb("dm")).rejects.toThrow(
        "Unknown `destination` `dm`.",
      );
      queueSlackApiResponse("conversations.info", {
        body: conversationsInfoOk({ channelId: "CPRIVATE", isPrivate: true }),
      });
      await expect(createFromWeb("<#CPRIVATE>")).rejects.toThrow(
        "Only a public channel can be named as a destination.",
      );
      queueSlackApiResponse("conversations.info", {
        body: conversationsInfoOk({ channelId: "CPUBLIC", isMember: false }),
      });
      await expect(createFromWeb("<#CPUBLIC>")).rejects.toThrow(
        `${testApp().config.bot.userName} is not in that channel.`,
      );
      queueSlackApiResponse("conversations.info", {
        body: conversationsInfoOk({ channelId: "CPUBLIC", isMember: true }),
      });
      const shared = await createFromWeb("<#CPUBLIC>");
      expect(shared.automation.is_creator).toBe(true);
      expect(getCapturedSlackApiCalls("conversations.join")).toEqual([]);
      await expect(
        readStoredTask(fixture.sql.db(), shared.automation.id),
      ).resolves.toMatchObject({
        creatorIdentityId: slackIdentity.id,
        destination: { teamId: TEAM_ID, channelId: "CPUBLIC" },
        conversationAccess: { audience: "channel", visibility: "public" },
        outcomes: [{ destination: { channelId: "CPUBLIC" } }],
      });
    } finally {
      await fixture.close();
    }
  });

  it("rejects automation writes from a Turn that no person started", async () => {
    // A child agent result has the person's Slack Actor but an Agent
    // invocation Source. Call the tools directly to check that they refuse it
    // even without the adapter's disabled check.
    const fixture = await useSchedulerSqlPlugin(testApp());
    try {
      const TEAM_ID = `TORIGIN${Date.now()}`;
      const resolveActorIdentity = vi.fn(async () => ({
        identity: {
          id: `identity:${TEAM_ID}:U123`,
          provider: "slack",
          providerSubjectId: "U123",
          providerTenantId: TEAM_ID,
        },
      }));
      const tools = createTools(
        [],
        {},
        {
          app: testApp(),
          turnTools: rootTurnTools,
          conversationId: "slack:C123:1700000000.100000",
          location: {
            id: `location:${TEAM_ID}:C123`,
            provider: "slack",
            teamId: TEAM_ID,
            channelId: "C123",
            threadTs: "1700000000.100000",
          },
          source: { kind: "parent_message" },
          destination: {
            platform: "slack",
            teamId: TEAM_ID,
            channelId: "C123",
          },
          actor: { platform: "slack", teamId: TEAM_ID, userId: "U123" },
          egress: {
            async fetch() {
              return new Response("ok");
            },
          },
          resolveActorIdentity,
          workspace: {} as Parameters<typeof getPluginTools>[0]["workspace"],
        },
        { toolState: createToolState() },
      );

      await expect(
        executeRegisteredTool(tools["createAutomation"]!, {
          instruction: "Post a weekly digest.",
          trigger: {
            type: "schedule",
            schedule: {
              kind: "recurring",
              frequency: "weekly",
              time: "09:00",
              weekdays: ["monday"],
              timezone: "America/Los_Angeles",
            },
          },
        }),
      ).rejects.toThrow("Automation tools need a Turn that a person started.");
      await expect(
        executeRegisteredTool(tools["deleteAutomation"]!, {
          automation_id: "sched_missing",
        }),
      ).rejects.toThrow("Automation tools need a Turn that a person started.");
      await expect(
        executeRegisteredTool(tools["createAutomation"]!, {
          instruction: "Summarize new channel messages.",
          trigger: {
            type: "event",
            namespace: "slack",
            label: "#general",
            events: ["message.posted"],
          },
        }),
      ).rejects.toThrow("Automation tools need a Turn that a person started.");
      expect(resolveActorIdentity).not.toHaveBeenCalled();
      await expect(
        listStoredTasksForTeam(fixture.sql.db(), TEAM_ID),
      ).resolves.toEqual([]);
    } finally {
      await fixture.close();
    }
  });
});

describe("Scheduled automation tool execution modes", () => {
  beforeEach(async () => {
    await initializeSchedulerSqlStore(testApp());
  });

  afterEach(async () => {
    await cleanupSchedulerSqlStore();
    vi.restoreAllMocks();
  });

  it("all write tools have executionMode sequential", () => {
    const context = createContext(testApp());

    const createTool = createAutomationTool(testApp(), context, NO_EVENTS);
    const listTool = createAgentOperationTool(
      searchAutomationsOperation,
      context.runtime,
    );
    const updateTool = createUpdateAutomationTool(
      testApp(),
      context,
      NO_EVENTS,
    );
    const deleteTool = createAgentOperationTool(
      deleteAutomationOperation,
      context.runtime,
    );
    const runNowTool = createAgentOperationTool(
      runAutomationNowOperation,
      context.runtime,
    );

    // Write tools must force sequential execution so a same-turn
    // searchAutomations cannot race ahead of a preceding scheduled-automation
    // create, update, or delete write.
    expect(createTool.executionMode).toBe("sequential");
    expect(updateTool.executionMode).toBe("sequential");
    expect(deleteTool.executionMode).toBe("sequential");
    expect(runNowTool.executionMode).toBe("sequential");

    // List is read-only; it inherits the sequential batch gate from any
    // write tool it shares a turn with (pi-agent-core makes the whole
    // batch sequential when any tool in it is sequential).
    expect(listTool.executionMode).not.toBe("sequential");
  });
});
