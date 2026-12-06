import { deleteAutomationOperation } from "@/automations/operations/delete-automation";
import { runAutomationNowOperation } from "@/automations/operations/run-automation-now";
import { createAgentOperationTool } from "@/chat/tools/operation";
import type { AppContext } from "@/app/context";
import { createUpdateAutomationTool } from "@/automations/tools/update";
import { searchAutomationsOperation } from "@/automations/operations/search-automations";
import { automationToolContext } from "@/automations/tool-access";
import {
  context,
  createTask,
  execute,
  useGitHubEvents,
  teamId,
} from "../fixtures/event-automations";
import { listConversationAnnotations } from "@/chat/plugins/annotations";
import { loadPendingMessageCards } from "@/chat/conversations/pending-cards";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { eq } from "drizzle-orm";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { getEventAutomation } from "@/automations/events/store";
import { juniorAutomations } from "@/db/schema/automations";
import {
  createConfiguredJuniorSqlFixture,
  type LocalJuniorSqlFixture,
} from "../fixtures/sql";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

vi.hoisted(() => {
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
  process.env["JUNIOR_SECRET"] = "event-automation-test-secret";
});

let fixture: LocalJuniorSqlFixture;

describe("event automation management", () => {
  let appContext: AppContext;
  beforeEach(async () => {
    fixture = createConfiguredJuniorSqlFixture(testApp());
    await migrateSchema(fixture.sql);
    await testApp().stores.conversations.recordActivity({
      conversationId: "test:event-annotations",
      destination: {
        platform: "local",
        conversationId: "test:event-annotations",
      },
      source: "local",
      nowMs: Date.now(),
    });
    appContext = await useGitHubEvents();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    const db = fixture.sql.db();
    await db
      .delete(juniorAutomations)
      .where(eq(juniorAutomations.teamId, teamId));
    await fixture.close();
    vi.restoreAllMocks();
  });

  it("lists in one channel and manages public tasks by id from another", async () => {
    // Slack turns record the public Destination before tools run.
    await appContext.stores.conversations.recordActivity({
      conversationId: `slack:${teamId}:C123:public-task`,
      actor: { platform: "slack", slackUserId: "U123", teamId },
      destination: { platform: "slack", teamId, channelId: "C123" },
      channelName: "reviews",
      visibility: "public",
    });
    const created = await createTask(
      appContext,
      "Address the requested changes.",
      undefined,
      undefined,
      context(appContext, "U123", "C123", "public", "1700000000.100000"),
      "creator",
    );
    expect(created).not.toHaveProperty("data");

    const listed = (await execute(
      createAgentOperationTool(
        searchAutomationsOperation,
        context(appContext, "U999", "C123", "public", "1700000000.200000"),
      ),
      {},
    )) as {
      automations: Array<{
        createdBy: { slackUserId: string };
        id: string;
      }>;
    };
    expect(listed).not.toHaveProperty("data");
    expect(listed.automations.map((task) => task.id)).toEqual([
      created.automation.id,
    ]);
    expect(listed.automations[0]).toMatchObject({
      trigger: { available: true },
    });
    const search = async (input: Record<string, unknown>) =>
      (
        (await execute(
          createAgentOperationTool(
            searchAutomationsOperation,
            context(appContext, "U999", "COTHER"),
          ),
          input,
        )) as { automations: Array<{ id: string }> }
      ).automations.map((task) => task.id);
    // A public automation is found from anywhere in the workspace, but not
    // as an automation of another conversation.
    expect(await search({})).toEqual([created.automation.id]);
    expect(await search({ scope: "current_conversation" })).toEqual([]);
    expect(await search({ scope: "mine" })).toEqual([]);
    expect(await search({ type: "event" })).toEqual([created.automation.id]);
    expect(await search({ type: "scheduled" })).toEqual([]);
    // Only a matching event starts an event automation.
    await expect(
      execute(
        createAgentOperationTool(
          runAutomationNowOperation,
          context(appContext, "U999", "COTHER"),
        ),
        { automation_id: created.automation.id },
      ),
    ).rejects.toThrow("Only scheduled automations can run now.");
    const update = (input: Record<string, unknown>) =>
      execute(
        createUpdateAutomationTool(
          appContext,
          automationToolContext(context(appContext, "U999", "COTHER")),
          buildEventCatalog(appContext),
        ),
        { automation_id: created.automation.id, ...input },
      );
    await expect(update({ status: "paused" })).resolves.toMatchObject({
      automation: { status: "paused" },
    });
    // The paused task still uses the creator's credentials.
    await expect(update({ status: "active" })).rejects.toThrow(
      "Only the creator can resume it or run it now.",
    );
    await update({ instruction: "Change a public task from another channel." });
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({
      credentialMode: "system",
      status: "paused",
      task: {
        kind: "instruction",
        instruction: "Change a public task from another channel.",
      },
    });
    await update({ status: "active" });
    // Setting the current status again changes nothing.
    await expect(update({ status: "active" })).resolves.toMatchObject({
      automation: { status: "active" },
    });
    await execute(
      createAgentOperationTool(
        deleteAutomationOperation,
        context(appContext, "U999", "COTHER"),
      ),
      { automation_id: created.automation.id },
    );
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({ status: "deleted" });
  });

  it("moves an event automation and its posts to the current conversation", async () => {
    // Slack turns record each public Destination before tools run.
    for (const channelId of ["C123", "CTARGET"]) {
      await appContext.stores.conversations.recordActivity({
        conversationId: `slack:${teamId}:${channelId}:move`,
        actor: { platform: "slack", slackUserId: "U123", teamId },
        destination: { platform: "slack", teamId, channelId },
        visibility: "public",
      });
    }
    const created = await createTask(
      appContext,
      "Address the requested changes.",
      undefined,
      undefined,
      context(appContext, "U123", "C123", "public"),
      "creator",
    );
    const update = (channelId: string, input: Record<string, unknown>) =>
      execute(
        createUpdateAutomationTool(
          appContext,
          automationToolContext(context(appContext, "U999", channelId)),
          buildEventCatalog(appContext),
        ),
        { automation_id: created.automation.id, ...input },
      );
    await update("C123", {
      outcomes: [
        { action: "send_message", destination: "current_conversation" },
      ],
    });

    const before = await getEventAutomation(
      fixture.sql.db(),
      created.automation.id,
    );

    await update("CTARGET", { destination: "current_conversation" });
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({
      destination: { channelId: "CTARGET" },
      destinationVisibility: "public",
      outcomes: [{ destination: { channelId: "CTARGET" } }],
      // Creator credentials stay with work that the creator approved.
      credentialMode: "system",
      trigger: before?.trigger,
    });
    // Replaying a move that already landed is a no-op success.
    await expect(
      update("CTARGET", { destination: "current_conversation" }),
    ).resolves.toMatchObject({
      automation: { id: created.automation.id },
    });
  });

  it("keeps private task updates in the owning channel or DM", async () => {
    const created = await createTask(
      appContext,
      "Address the requested changes.",
      undefined,
      undefined,
      context(appContext, "U123", "D123", "private"),
    );

    await expect(
      execute(
        createUpdateAutomationTool(
          appContext,
          automationToolContext(
            context(appContext, "U999", "COTHER", "public"),
          ),
          buildEventCatalog(appContext),
        ),
        {
          automation_id: created.automation.id,
          instruction: "Change a private task from another channel.",
        },
      ),
    ).rejects.toThrow("Automation was not found.");
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({
      task: {
        kind: "instruction",
        instruction: "Address the requested changes.",
      },
    });
  });

  it("reports when a stored task trigger is not currently available", async () => {
    const created = await createTask(
      appContext,
      "Address the requested changes.",
    );

    // With no plugins, no plugin supports the stored trigger.
    const withoutPlugins = { ...appContext, plugins: [] };
    const listed = (await execute(
      createAgentOperationTool(
        searchAutomationsOperation,
        context(withoutPlugins),
      ),
      {},
    )) as {
      automations: Array<{ id: string; trigger: { available: boolean } }>;
    };
    expect(listed.automations).toEqual([
      expect.objectContaining({
        id: created.automation.id,
        trigger: expect.objectContaining({
          available: false,
          problems: ["The plugin for this source is not enabled."],
        }),
      }),
    ]);
  });

  it("changes one trigger field and keeps the rest", async () => {
    const created = await createTask(
      appContext,
      "Address the requested changes.",
    );
    const update = createUpdateAutomationTool(
      appContext,
      automationToolContext(context(appContext)),
      buildEventCatalog(appContext),
    );
    const saved = await getEventAutomation(
      fixture.sql.db(),
      created.automation.id,
    );

    await execute(update, {
      automation_id: created.automation.id,
      trigger: { type: "event", match: { pull_request: 1176 } },
    });
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({
      trigger: {
        namespace: "github",
        label: saved?.trigger.label,
        events: saved?.trigger.events,
        match: { repo: "getsentry/junior", pullRequest: 1176 },
      },
    });

    await expect(
      execute(update, {
        automation_id: created.automation.id,
        trigger: { type: "event", namespace: "slack" },
      }),
    ).rejects.toThrow(
      "A trigger with a new namespace needs label and events too.",
    );
  });

  it("searches by state and scope", async () => {
    const created = await createTask(
      appContext,
      "Address the requested changes.",
    );
    const runtime = context(appContext);
    const tools = automationToolContext(runtime);
    await execute(
      createUpdateAutomationTool(
        appContext,
        tools,
        buildEventCatalog(appContext),
      ),
      { automation_id: created.automation.id, status: "paused" },
    );
    const search = createAgentOperationTool(
      searchAutomationsOperation,
      runtime,
    );
    const ids = async (input: Record<string, unknown>) =>
      (
        (await execute(search, input)) as {
          automations: Array<{ id: string }>;
        }
      ).automations.map((automation) => automation.id);

    expect(await ids({ state: "paused" })).toEqual([created.automation.id]);
    expect(await ids({ state: "active" })).toEqual([]);
    // A paused Automation never needs attention.
    expect(await ids({ scope: "attention" })).toEqual([]);
  });

  it("keeps creator credentials bound to creator-authorized execution", async () => {
    const created = await createTask(
      appContext,
      "Address the requested changes.",
      undefined,
      undefined,
      undefined,
      "creator",
    );

    await expect(
      execute(
        createUpdateAutomationTool(
          appContext,
          automationToolContext(context(appContext, "U999")),
          buildEventCatalog(appContext),
        ),
        {
          automation_id: created.automation.id,
          credential_mode: "creator",
        },
      ),
    ).rejects.toThrow(
      "Only the event automation creator can enable creator credential use.",
    );
    await execute(
      createUpdateAutomationTool(
        appContext,
        automationToolContext(context(appContext, "U999")),
        buildEventCatalog(appContext),
      ),
      {
        automation_id: created.automation.id,
        trigger: {
          type: "event",
          namespace: "github",
          label: "Updated GitHub PR label",
          events: ["pull_request.review.changes_requested"],
        },
      },
    );
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({
      credentialMode: "creator",
      trigger: {
        label: "Updated GitHub PR label",
        match: { repo: "getsentry/junior", pullRequest: 1174 },
      },
    });

    await execute(
      createUpdateAutomationTool(
        appContext,
        automationToolContext(context(appContext, "U999")),
        buildEventCatalog(appContext),
      ),
      {
        automation_id: created.automation.id,
        trigger: {
          type: "event",
          namespace: "github",
          label: "GitHub PR getsentry/junior#1176",
          events: ["pull_request.review.changes_requested"],
          match: { pull_request: 1176 },
        },
      },
    );
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({
      credentialMode: "system",
      trigger: { match: { repo: "getsentry/junior", pullRequest: 1176 } },
    });

    await execute(
      createUpdateAutomationTool(
        appContext,
        automationToolContext(context(appContext)),
        buildEventCatalog(appContext),
      ),
      {
        automation_id: created.automation.id,
        instruction: null,
        trigger: null,
        credential_mode: "creator",
      },
    );
    await execute(
      createUpdateAutomationTool(
        appContext,
        automationToolContext(context(appContext, "U999")),
        buildEventCatalog(appContext),
      ),
      {
        automation_id: created.automation.id,
        instruction: "Address the requested changes.",
      },
    );
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({
      credentialMode: "creator",
    });
    await execute(
      createUpdateAutomationTool(
        appContext,
        automationToolContext(context(appContext, "U999")),
        buildEventCatalog(appContext),
      ),
      {
        automation_id: created.automation.id,
        instruction: "Only summarize the requested changes.",
      },
    );
    expect(
      await getEventAutomation(fixture.sql.db(), created.automation.id),
    ).toMatchObject({
      credentialMode: "system",
      task: {
        kind: "instruction",
        instruction: "Only summarize the requested changes.",
      },
    });
  });

  it("deletes an event automation", async () => {
    const created = await createTask(
      appContext,
      "Summarize the requested changes.",
      "event-automation-replayed-create",
    );

    const deleted = await execute(
      createAgentOperationTool(
        deleteAutomationOperation,
        context(appContext, "U999"),
      ),
      {
        automation_id: created.automation.id,
      },
    );
    expect(deleted).not.toHaveProperty("cards");
    expect(deleted).not.toHaveProperty("objectCards");
    // The tools ran in this Conversation, so it holds the Annotation.
    const conversationId = "test:event-annotations";
    await appContext.stores.events.append(conversationId, [
      {
        createdAtMs: 1,
        data: {
          type: "tool_result",
          toolName: "createAutomation",
          details: created,
          isError: false,
        },
      },
      {
        createdAtMs: 2,
        data: {
          type: "tool_result",
          toolName: "deleteAutomation",
          details: deleted,
          isError: false,
        },
      },
    ]);

    // The reply shows no card for the deleted Automation, not even the

    // create's card, but Linked work keeps it.
    await expect(
      loadPendingMessageCards(appContext, conversationId),
    ).resolves.toEqual([]);
    await expect(
      listConversationAnnotations(appContext.sql.db(), conversationId),
    ).resolves.toMatchObject([
      { key: created.automation.id, objectType: "automation" },
    ]);
    await expect(
      execute(
        createUpdateAutomationTool(
          appContext,
          automationToolContext(context(appContext, "U999")),
          buildEventCatalog(appContext),
        ),
        {
          automation_id: created.automation.id,
          instruction: "Try to update the deleted task.",
        },
      ),
    ).rejects.toThrow("Automation was not found.");
    // With no plugins, no plugin supports the stored trigger.
    const withoutPlugins = { ...appContext, plugins: [] };
    const listed = (await execute(
      createAgentOperationTool(
        searchAutomationsOperation,
        context(withoutPlugins),
      ),
      {},
    )) as {
      automations: unknown[];
    };
    expect(listed.automations).toEqual([]);

    const recreated = await createTask(
      appContext,
      "Summarize the requested changes after delete.",
      "event-automation-replayed-create",
    );
    expect(recreated.automation).toMatchObject({
      id: created.automation.id,
      task: {
        kind: "instruction",
        instruction: "Summarize the requested changes after delete.",
      },
    });
    await expect(
      getEventAutomation(fixture.sql.db(), created.automation.id),
    ).resolves.toMatchObject({
      id: created.automation.id,
      status: "active",
      task: {
        kind: "instruction",
        instruction: "Summarize the requested changes after delete.",
      },
    });
  });
});
