import type { AppContext } from "@/app/context";
import {
  createPluginAnnotations,
  listConversationAnnotations,
} from "@/chat/plugins/annotations";
import { readConversationDetail } from "@/api/conversations/detail";
import { saveAutomationCardResult } from "@/chat/automations/result";
import { http, HttpResponse } from "msw";
import { githubPlugin } from "@sentry/junior-github";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { createMemoryState } from "@chat-adapter/state-memory";
import { recordAutomationExecution } from "@/chat/automations/execution-stats";
import { getDashboardTaskLink } from "@/chat/dashboard-link";
import {
  blockEventAutomation,
  createEventAutomation,
} from "@/chat/event-automations/store";
import { upsertIdentity } from "@/chat/identities/sql";
import { handleSlackWebhook } from "@/chat/ingress/slack-webhook";
import { saveScheduledAutomation } from "@/chat/scheduled-automations/tasks";
import type { ScheduledAutomation } from "@/chat/scheduled-automations/types";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import { renderSlackObjectCard } from "@/chat/slack/object-card";
import {
  createConversationWorkQueueTestAdapter,
  createNoopSlackWebhookRuntime,
} from "../../fixtures/conversation-work";
import {
  GITHUB_API,
  GITHUB_REPO,
  linkGitHubMember,
  pullRequest,
  stubGitHubApp,
} from "../../fixtures/github-objects";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { linkSlackUser } from "../../fixtures/slack-user";
import { signedInViewer } from "../../fixtures/user";
import { mswServer } from "../../msw/server";
import { createSlackWebhookTestClient } from "../../fixtures/slack/webhook-client";
import { resetSlackApiMockState } from "../../msw/handlers/slack-api";
import { useAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";

const testApp = useAppContext(() => ({
  options: { dashboard: { baseURL: "https://junior.example.com" } },
}));

const SIGNING_SECRET = "test-signing-secret";

async function requestDetails(
  app: AppContext,
  id: string,
  user = "U123",
  teamId = "T123",
  type = "automation",
) {
  const client = createSlackWebhookTestClient({
    signingSecret: SIGNING_SECRET,
  });
  const waitUntil = client.waitUntil();
  const queue = createConversationWorkQueueTestAdapter();
  const response = await handleSlackWebhook({
    request: client.event({
      type: "event_callback",
      team_id: teamId,
      event: {
        type: "entity_details_requested",
        user,
        external_ref: { id, type },
        trigger_id: `trigger-${id}`,
        // The URL and channel must not grant access or select the object.
        entity_url: "https://untrusted.example/automations/other",
        channel: "C123",
      },
    }),
    waitUntil: waitUntil.fn,
    services: {
      app: app,
      getSlackAdapter: () =>
        createJuniorSlackAdapter({
          botToken: "xoxb-test-token",
          botUserId: "U0BOT",
          signingSecret: SIGNING_SECRET,
        }),
      queue,
      runtime: createNoopSlackWebhookRuntime(),
      state: createMemoryState(),
    },
  });
  expect(response.status).toBe(200);
  await waitUntil.flush();
  expect(queue.sentRecords()).toEqual([]);
  expect(slackApiOutbox.messages()).toEqual([]);
  return slackApiOutbox.calls("entity.presentDetails").at(-1)?.params;
}

async function saveReminder(): Promise<ScheduledAutomation> {
  const identity = await upsertIdentity(testApp(), testApp().sql, {
    kind: "user",
    provider: "slack",
    providerTenantId: "T123",
    providerSubjectId: "U123",
    email: "owner@example.com",
    emailVerified: true,
  });
  const task: ScheduledAutomation = {
    id: "sched_reminder",
    title: "Water reminder",
    createdBy: { slackUserId: "U123", fullName: "Reminder owner" },
    creatorIdentityId: identity.id,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
    credentialMode: "creator",
    destination: { platform: "slack", teamId: "T123", channelId: "D123" },
    conversationAccess: { audience: "direct", visibility: "private" },
    outcomes: [],
    schedule: {
      kind: "recurring",
      description: "Every day at noon",
      timezone: "UTC",
      recurrence: {
        frequency: "daily",
        interval: 1,
        startDate: "2026-09-23",
        time: { hour: 12, minute: 0 },
      },
    },
    status: "active",
    nextRunAtMs: Date.now() + 86_400_000,
    task: {
      kind: "instruction",
      instruction:
        "Remind me to drink water.\n\n- Keep the reminder brief.\n- Include **one** useful tip.",
    },
  };
  await saveScheduledAutomation(testApp(), testApp().sql.db(), task);
  return task;
}

describe("Slack Work Object details", () => {
  beforeEach(() => {
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test-token");
    resetSlackApiMockState();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    resetSlackApiMockState();
  });

  it("shows an annotation's label and link only within the viewer's Conversation access", async () => {
    await saveReminder();
    const conversationId = "slack:D123:annotation";
    // A long key must still fit the 128-character Slack reference.
    const key = `repo/修正#1:"quoted"/${"segment/".repeat(25)}`;
    await testApp().stores.conversations.recordActivity({
      conversationId,
      actor: { platform: "slack", teamId: "T123", slackUserId: "U123" },
      destination: { platform: "slack", teamId: "T123", channelId: "D123" },
      visibility: "private",
    });
    await createPluginAnnotations({
      conversationId,
      plugin: "objects",
      db: testApp().sql.db(),
    }).upsert({
      kind: "object",
      key,
      title: "Saved issue",
      objectType: "task",
      url: "https://example.com/issues/1",
    });
    const id = renderSlackObjectCard(
      testApp(),
      {
        kind: "object",
        plugin: "objects",
        key,
        label: "ENG-1",
        title: "Saved issue",
        objectType: "task",
        url: "https://example.com/issues/1",
      },
      conversationId,
    ).entity!.external_ref.id;
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    // No plugin reads the object, so details show only the label and link.
    const details = await requestDetails(
      testApp(),
      id,
      "U123",
      "T123",
      "annotation",
    );
    expect(details).toMatchObject({
      metadata: {
        entity_type: "slack#/entities/task",
        external_ref: { id, type: "annotation" },
        url: "https://example.com/issues/1",
        entity_payload: { attributes: { title: { text: "example.com" } } },
      },
    });
    expect(JSON.stringify(details)).not.toContain("Saved issue");
    const denied = await requestDetails(
      testApp(),
      id,
      "U999",
      "T123",
      "annotation",
    );
    expect(denied).toMatchObject({ error: { status: "not_found" } });
    expect(denied).not.toHaveProperty("metadata");
    // Cards already posted with the earlier reference form keep their details.
    await createPluginAnnotations({
      conversationId,
      plugin: "objects",
      db: testApp().sql.db(),
    }).upsert({
      kind: "object",
      key: "repo#2",
      title: "Legacy card",
      objectType: "task",
      url: "https://example.com/issues/2",
    });
    const legacyId = Buffer.from(
      JSON.stringify([conversationId, "objects", "repo#2"]),
    ).toString("base64url");
    expect(
      await requestDetails(testApp(), legacyId, "U123", "T123", "annotation"),
    ).toMatchObject({
      metadata: {
        external_ref: { id: legacyId, type: "annotation" },
        entity_payload: { attributes: { title: { text: "example.com" } } },
      },
    });
    expect(
      await requestDetails(testApp(), legacyId, "U999", "T123", "annotation"),
    ).toMatchObject({ error: { status: "not_found" } });
    for (const invalidId of [
      JSON.stringify([conversationId, "objects", key]),
      Buffer.from('{"not":"a reference tuple"}').toString("base64url"),
    ]) {
      expect(
        await requestDetails(
          testApp(),
          invalidId,
          "U123",
          "T123",
          "annotation",
        ),
      ).toMatchObject({ error: { status: "not_found" } });
    }
  });

  it("reads an annotation's object live for the viewer, and shows only its label to a viewer who cannot read it", async () => {
    stubGitHubApp();
    mswServer.use(
      http.get(`${GITHUB_API}/pulls/37`, () =>
        HttpResponse.json(
          pullRequest(37, {
            merged: true,
            state: "closed",
            title: "Show live card details",
          }),
        ),
      ),
      // What GitHub shows signed out.
      http.get(
        `${GITHUB_REPO}/pull/37`,
        () => new HttpResponse(null, { status: 404 }),
      ),
    );
    const created = await createTestApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    // Alice sees the repository on GitHub. Bob has no GitHub account.
    await linkGitHubMember(created.context);
    await linkSlackUser(created.context, "bob@example.com", "UBOB");
    const annotation = {
      kind: "object" as const,
      key: "getsentry/junior#37",
      title: "Draft: live card details",
      objectType: "code_change" as const,
      url: `${GITHUB_REPO}/pull/37`,
    };
    // The posted card is a snapshot. Details never show it.
    const card = {
      ...annotation,
      plugin: "github",
      label: "Saved label",
      status: "open",
    };
    const details = async (slackUserId: string) => {
      const conversationId = `slack:D${slackUserId}:pull-request`;
      await created.context.stores.conversations.recordActivity({
        conversationId,
        actor: { platform: "slack", teamId: "T123", slackUserId },
        destination: {
          platform: "slack",
          teamId: "T123",
          channelId: `D${slackUserId}`,
        },
        visibility: "private",
      });
      await createPluginAnnotations({
        conversationId,
        plugin: "github",
        db: created.context.sql.db(),
      }).upsert(annotation);
      const id = renderSlackObjectCard(created.context, card, conversationId)
        .entity!.external_ref.id;
      return await requestDetails(
        created.context,
        id,
        slackUserId,
        "T123",
        "annotation",
      );
    };

    try {
      expect(await details("UALICE")).toMatchObject({
        metadata: {
          entity_payload: {
            attributes: { title: { text: "Show live card details" } },
            custom_fields: expect.arrayContaining([
              expect.objectContaining({ key: "status", value: "merged" }),
            ]),
          },
        },
      });
      const outsider = await details("UBOB");
      expect(outsider).toMatchObject({
        metadata: {
          entity_payload: {
            attributes: { title: { text: "getsentry/junior#37" } },
          },
        },
      });
      expect(JSON.stringify(outsider)).not.toMatch(
        /Draft: live card details|Saved label|Show live card details|"open"|"merged"/,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads an Automation's annotation live, so a later change shows without a write", async () => {
    const task = await saveReminder();
    const conversationId = "slack:C123:automation";
    await testApp().stores.conversations.recordActivity({
      conversationId,
      actor: { platform: "slack", teamId: "T123", slackUserId: "U123" },
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      visibility: "public",
    });
    const url = getDashboardTaskLink(testApp(), task.id)!;
    await saveAutomationCardResult(
      testApp(),
      conversationId,
      { id: task.id, title: task.title ?? null, url },
      { task: task.task, fallbackTitle: "Scheduled automation" },
      "created",
    );
    const stored = await listConversationAnnotations(
      testApp().sql.db(),
      conversationId,
    );
    expect(stored).toMatchObject([{ key: task.id, title: task.title, url }]);
    expect(JSON.stringify(stored)).not.toMatch(/active|Every day|drink/);
    const owner = await signedInViewer(testApp(), "owner@example.com");
    const live = async () =>
      (
        await readConversationDetail(testApp(), conversationId, {
          viewer: owner,
        })
      )?.annotations;
    expect(await live()).toMatchObject([
      {
        kind: "object",
        key: task.id,
        objectType: "automation",
        plugin: "junior",
        status: "active",
        title: "Water reminder",
        trigger: "Every day at noon",
        url,
      },
    ]);
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      status: "paused",
    });
    expect(await live()).toMatchObject([{ key: task.id, status: "paused" }]);
    // Another person cannot see the private Automation: only the stored
    // title, its label, and the link.
    const other = await readConversationDetail(testApp(), conversationId, {
      viewer: await signedInViewer(testApp(), "other@example.com"),
    });
    expect(other?.annotations).toMatchObject([
      { key: task.id, label: "Automation", title: task.title, url },
    ]);
    expect(JSON.stringify(other?.annotations)).not.toMatch(/active|Every day/);
  });

  it("loads a private scheduled Automation for its owner and refreshes its saved facts", async () => {
    const task = await saveReminder();
    expect(await requestDetails(testApp(), task.id)).toMatchObject({
      trigger_id: `trigger-${task.id}`,
      metadata: {
        external_ref: { id: task.id, type: "automation" },
        entity_type: "slack#/entities/item",
        url: `https://junior.example.com/automations/${task.id}`,
        entity_payload: {
          attributes: {
            title: { text: "Water reminder" },
            display_type: "Automation",
          },
          custom_fields: [
            { key: "status", value: "active" },
            {
              key: "description",
              label: "Instruction",
              value:
                "Remind me to drink water.\n\n- Keep the reminder brief.\n- Include **one** useful tip.",
              format: "markdown",
            },
            { key: "trigger", value: "Every day at noon" },
            {
              key: "next_run",
              type: "slack#/types/timestamp",
              value: Math.floor(task.nextRunAtMs! / 1000),
            },
            { key: "outcomes", value: "None (silent)" },
            { key: "destination", value: "Direct message · private" },
            { key: "created_by", value: "Reminder owner" },
            {
              key: "date_created",
              type: "slack#/types/timestamp",
              value: Math.floor(task.createdAtMs / 1000),
            },
            { key: "executions", value: "0 total · 0 in the last 30 days" },
            { key: "last_run", value: "Never run" },
          ],
        },
      },
    });
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      title: "Updated reminder",
      status: "blocked",
      nextRunAtMs: undefined,
      task: { kind: "instruction", instruction: "Updated instruction." },
      outcomes: [{ action: "send_message", destination: task.destination }],
    });
    await testApp().stores.conversations.recordActivity({
      conversationId: "agent-dispatch:reminder-run",
      actor: { platform: "slack", teamId: "T123", slackUserId: "U123" },
      destination: task.destination,
      visibility: "private",
      title: "Reminder execution",
    });
    const executedAtMs = Date.now();
    await recordAutomationExecution(testApp(), task.id, {
      conversationId: "agent-dispatch:reminder-run",
      executionId: "reminder-run",
      nowMs: executedAtMs,
      status: "completed",
    });
    const refreshed = await requestDetails(testApp(), task.id);
    expect(refreshed).toMatchObject({
      metadata: {
        entity_payload: {
          attributes: { title: { text: "Updated reminder" } },
          custom_fields: expect.arrayContaining([
            expect.objectContaining({
              key: "status",
              value: "blocked",
            }),
            expect.objectContaining({
              key: "description",
              value: "Updated instruction.",
            }),
            expect.objectContaining({ key: "next_run", value: "None" }),
            expect.objectContaining({
              key: "warning",
              value: "This automation is blocked.",
            }),
            expect.objectContaining({ key: "outcomes", value: "1 message" }),
            expect.objectContaining({
              key: "executions",
              value: "1 total · 1 in the last 30 days",
            }),
            expect.objectContaining({
              key: "last_run",
              type: "slack#/types/timestamp",
              value: Math.floor(executedAtMs / 1000),
              link: "https://junior.example.com/conversations/agent-dispatch%3Areminder-run",
            }),
          ]),
        },
      },
    });
    // A completed Automation does not need attention.
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      status: "completed",
    });
    const completed = await requestDetails(testApp(), task.id);
    expect(completed).toMatchObject({
      metadata: {
        entity_payload: {
          custom_fields: expect.arrayContaining([
            expect.objectContaining({ key: "status", value: "completed" }),
          ]),
        },
      },
    });
    expect(completed).not.toMatchObject({
      metadata: {
        entity_payload: {
          custom_fields: expect.arrayContaining([
            expect.objectContaining({ key: "warning" }),
          ]),
        },
      },
    });
  });

  it("loads public event Automations for another user in the same workspace", async () => {
    await saveReminder();
    await testApp().stores.conversations.recordActivity({
      conversationId: "slack:C123:public",
      actor: {
        platform: "slack",
        teamId: "T123",
        slackUserId: "U999",
        email: "other@example.com",
      },
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      channelName: "project",
      visibility: "public",
      title: "Public automation",
    });
    const creator = await upsertIdentity(testApp(), testApp().sql, {
      kind: "user",
      provider: "slack",
      providerTenantId: "T123",
      providerSubjectId: "U999",
    });
    await createEventAutomation(testApp(), testApp().sql.db(), {
      id: "event_public",
      title: "Issue updates",
      createdAtMs: Date.now(),
      createdBy: { slackUserId: "U999" },
      creatorIdentityId: creator.id,
      credentialMode: "system",
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      destinationVisibility: "public",
      outcomes: [],
      task: { kind: "instruction", instruction: "Summarize the closed issue." },
      trigger: {
        namespace: "linear",
        resourceType: "issue",
        identifier: "ACME-42",
        label: "Issue",
        events: ["issue.closed"],
        match: { action: ["closed", "resolved"] },
      },
    });
    expect(await requestDetails(testApp(), "event_public")).toMatchObject({
      metadata: {
        external_ref: { id: "event_public", type: "automation" },
        entity_payload: {
          attributes: {
            title: { text: "Issue updates" },
            display_type: "Automation",
          },
          custom_fields: expect.arrayContaining([
            expect.objectContaining({
              key: "status",
              value: "unavailable",
            }),
            expect.objectContaining({
              key: "description",
              value: "Summarize the closed issue.",
            }),
            expect.objectContaining({ key: "source", value: "linear" }),
            expect.objectContaining({
              key: "resource",
              value: "Issue · ACME-42",
            }),
            expect.objectContaining({ key: "events", value: "issue closed" }),
            expect.objectContaining({
              key: "filters",
              value: "action is closed or resolved",
            }),
            expect.objectContaining({
              key: "destination",
              value: "#project · public",
            }),
            expect.objectContaining({
              key: "warning",
              // Linear is not enabled here, so the saved trigger has a problem.
              value:
                "Trigger unavailable. The plugin for this source is not enabled.",
            }),
          ]),
        },
      },
    });
    const reason = "This run needs a connected Linear account.";
    await blockEventAutomation(
      testApp(),
      testApp().sql.db(),
      "event_public",
      reason,
    );
    expect(await requestDetails(testApp(), "event_public")).toMatchObject({
      metadata: {
        entity_payload: {
          custom_fields: expect.arrayContaining([
            expect.objectContaining({ key: "status", value: "blocked" }),
            expect.objectContaining({
              key: "warning",
              value: `${reason} Trigger unavailable. The plugin for this source is not enabled.`,
            }),
          ]),
        },
      },
    });
    expect(
      await requestDetails(testApp(), "event_public", "U123", "T_OTHER"),
    ).toEqual({
      trigger_id: "trigger-event_public",
      error: { status: "not_found" },
    });
  });

  it("returns no object facts for private, deleted, or missing Automations", async () => {
    const task = await saveReminder();
    await upsertIdentity(testApp(), testApp().sql, {
      kind: "user",
      provider: "slack",
      providerTenantId: "T123",
      providerSubjectId: "U999",
      email: "other@example.com",
      emailVerified: true,
    });
    expect(await requestDetails(testApp(), task.id, "U999")).toEqual({
      trigger_id: `trigger-${task.id}`,
      error: { status: "not_found" },
    });
    await saveScheduledAutomation(testApp(), testApp().sql.db(), {
      ...task,
      status: "deleted",
    });
    for (const id of [task.id, "sched_missing"]) {
      expect(await requestDetails(testApp(), id)).toEqual({
        trigger_id: `trigger-${id}`,
        error: { status: "not_found" },
      });
    }
  });
});
