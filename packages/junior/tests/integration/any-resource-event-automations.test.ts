import { createAutomationTool } from "@/chat/automations/tools/create";
import { createUpdateAutomationTool } from "@/chat/automations/tools/update";
import { automationToolContext } from "@/chat/automations/tool-access";
import { githubPlugin } from "@sentry/junior-github";
import { sentryPlugin } from "@sentry/junior-sentry";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { getDispatchRecord } from "@/chat/agent-dispatch/store";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { ingestEventAutomations } from "@/chat/event-automations/ingest";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import type { EventAutomationRecord } from "@/chat/event-automations/types";
import { juniorAutomations } from "@/db/schema/automations";
import {
  createConversationWorkQueueTestAdapter,
  type ConversationWorkQueueTestAdapter,
} from "../fixtures/conversation-work";
import { context, execute, teamId } from "../fixtures/event-automations";
import {
  createConfiguredJuniorSqlFixture,
  type LocalJuniorSqlFixture,
} from "../fixtures/sql";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

const testApp = useAppContext();

vi.hoisted(() => {
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
  process.env["JUNIOR_SECRET"] = "event-automation-test-secret";
});

let fixture: LocalJuniorSqlFixture;
let queue: ConversationWorkQueueTestAdapter;

describe("event automations with no identifier", () => {
  beforeEach(async () => {
    fixture = createConfiguredJuniorSqlFixture(testApp());
    await migrateSchema(fixture.sql);
    queue = createConversationWorkQueueTestAdapter();
    // The automation tools save cards to the creation Conversation.
    await testApp().stores.conversations.recordActivity({
      conversationId: "test:event-annotations",
      destination: {
        platform: "local",
        conversationId: "test:event-annotations",
      },
      source: "local",
      nowMs: Date.now(),
    });
  });

  afterEach(async () => {
    await fixture.sql
      .db()
      .delete(juniorAutomations)
      .where(eq(juniorAutomations.teamId, teamId));
    await fixture.close();
    vi.restoreAllMocks();
  });

  it("runs a trigger with no identifier once for each event, within its filters", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
    const { context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([
        githubPlugin({
          pullRequestEvents: {
            guidance: { "pull_request.opened": "Check the description." },
          },
        }),
      ]),
    });
    try {
      const catalog = buildEventCatalog(appContext);
      const create = (trigger: Record<string, unknown>, toolCallId: string) =>
        execute(
          createAutomationTool(
            appContext,
            automationToolContext(context(appContext)),
            catalog,
          ),
          {
            instruction: "Review the new pull request.",
            trigger: { type: "event", ...trigger },
          },
          toolCallId,
        ) as Promise<{
          automation: {
            id: string;
            trigger: { identifier: unknown; resource_type: unknown };
          };
        }>;
      const trigger = {
        namespace: "github",
        label: "New pull requests in getsentry/junior",
        events: ["pull_request.opened"],
      };

      // Pull request text can come from a private repository, so the
      // trigger must name one.
      await expect(create(trigger, "no-repo")).rejects.toThrow(
        'This GitHub trigger cannot be saved. This trigger needs a "repo" filter (match.repo), because "pull_request.opened" cannot run for every resource.',
      );
      // Filters select one resource. The tools take no identifier.
      await expect(
        create(
          {
            ...trigger,
            identifier: "getsentry/junior#1",
            resource_type: "pull_request",
          },
          "identifier-input",
        ),
      ).rejects.toThrow('Unrecognized keys: "identifier", "resource_type"');
      // Event data has a lowercase repo, so the saved filter does too.
      const created = await create(
        { ...trigger, match: { repo: "getsentry/Junior" } },
        "any-pull-request",
      );
      expect(created.automation.trigger).toMatchObject({
        identifier: null,
        resource_type: null,
        match: { repo: "getsentry/junior" },
      });
      const [row] = await fixture.sql
        .db()
        .select()
        .from(juniorAutomations)
        .where(eq(juniorAutomations.id, created.automation.id));
      expect(row?.identifier).toBeNull();
      // The runtime gate skips rows that no tool can save: a broad pull
      // request row with no repo filter, a row whose identifier column and
      // saved trigger disagree, and a row that does not parse. The good row
      // still runs.
      const record = row!.record as EventAutomationRecord;
      await fixture.sql
        .db()
        .insert(juniorAutomations)
        .values([
          {
            ...row!,
            id: "evt_no_repo_filter",
            record: {
              ...record,
              trigger: { ...record.trigger, match: undefined },
            },
          },
          {
            ...row!,
            id: "evt_column_without_identifier",
            record: {
              ...record,
              trigger: {
                ...record.trigger,
                identifier: "getsentry/sentry#7",
                resourceType: "pull_request",
                match: undefined,
              },
            },
          },
          { ...row!, id: "evt_bad_record" },
        ]);
      await fixture.sql
        .db()
        .update(juniorAutomations)
        .set({
          record: sql`jsonb_set(${juniorAutomations.record}, '{task}', 'null'::jsonb)`,
        })
        .where(eq(juniorAutomations.id, "evt_bad_record"));
      // Deployment facts can run for every repository with no filter.
      await create(
        {
          namespace: "github",
          label: "Failed deployments",
          events: ["deployment.failed"],
        },
        "any-deployment",
      );

      // The plugin publishes one copy for the pull request and one for its
      // repository. Both have one event key, so the automation runs once.
      const opened = (eventKey: string, repo: string) =>
        [`${repo}#7`, repo].map((identifier) => ({
          eventKey,
          eventType: "pull_request.opened",
          occurredAtMs: Date.now(),
          namespace: "github",
          identifier,
          trustedSummary: "A pull request was opened.",
          data: { pullRequest: 7, repo },
        }));
      const ingestAll = async (events: ReturnType<typeof opened>) => {
        let dispatched = 0;
        for (const event of events) {
          dispatched += (
            await ingestEventAutomations(appContext, event, {
              queue,
              teamId,
            })
          ).dispatched;
        }
        return dispatched;
      };
      expect(
        await ingestAll(opened("github:opened-1", "getsentry/junior")),
      ).toBe(1);
      expect(
        await ingestAll(opened("github:opened-2", "getsentry/sentry")),
      ).toBe(0);
      const [sent] = queue.sentRecords();
      const dispatch = await getDispatchRecord(
        appContext,
        sent!.conversationId.replace(/^agent-dispatch:/, ""),
      );
      // Guidance belongs to the event, so a trigger with no resource type
      // gets it too.
      expect(dispatch?.input).toContain("Check the description.");
      expect(dispatch?.input).toContain(
        '<task about="New pull requests in getsentry/junior"',
      );

      // An update changes only the filters that it names, so it cannot
      // make a trigger broad by leaving one out.
      const one = await create(
        {
          ...trigger,
          label: "getsentry/junior#7",
          match: { repo: "getsentry/junior", pull_request: 7 },
        },
        "one-pull-request",
      );
      const update = (
        automationId: string,
        next: Record<string, unknown>,
        toolCallId: string,
      ) =>
        execute(
          createUpdateAutomationTool(
            appContext,
            automationToolContext(context(appContext)),
            catalog,
          ),
          { automation_id: automationId, trigger: { type: "event", ...next } },
          toolCallId,
        ) as Promise<{
          automation: { trigger: Record<string, unknown> };
        }>;
      const edited = { ...trigger, label: "Opened getsentry/junior#7" };
      await expect(
        update(one.automation.id, edited, "keep-filters"),
      ).resolves.toMatchObject({
        automation: {
          trigger: { match: { repo: "getsentry/junior", pull_request: 7 } },
        },
      });
      // Null removes a filter. The pull request events still need a repo.
      await expect(
        update(
          one.automation.id,
          { ...edited, match: { repo: null } },
          "drop-repo",
        ),
      ).rejects.toThrow('This trigger needs a "repo" filter (match.repo)');
      const repoWide = await update(
        one.automation.id,
        { ...edited, match: { pull_request: null } },
        "drop-pull-request",
      );
      expect(repoWide.automation.trigger["match"]).toEqual({
        repo: "getsentry/junior",
      });

      // A saved trigger with an identifier keeps running and keeps its
      // identifier when the tools edit it.
      await fixture.sql
        .db()
        .insert(juniorAutomations)
        .values({
          ...row!,
          id: "evt_saved_identifier",
          identifier: "getsentry/junior#9",
          record: {
            ...record,
            trigger: {
              ...record.trigger,
              identifier: "getsentry/junior#9",
              resourceType: "pull_request",
              match: undefined,
            },
          },
        });
      await expect(
        update("evt_saved_identifier", edited, "edit-saved-identifier"),
      ).resolves.toMatchObject({
        automation: {
          trigger: {
            identifier: "getsentry/junior#9",
            resource_type: "pull_request",
          },
        },
      });
      expect(
        await ingestAll(
          opened("github:opened-9", "getsentry/junior").map((event) => ({
            ...event,
            identifier: event.identifier.replace("#7", "#9"),
            data: { ...event.data, pullRequest: 9 },
          })),
        ),
      ).toBe(3);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("skips events that an exclude filter names", async () => {
    vi.stubEnv("SENTRY_WEBHOOK_SECRET", "test-secret");
    const { context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([sentryPlugin()]),
    });
    try {
      const catalog = buildEventCatalog(appContext);
      const trigger = {
        type: "event",
        namespace: "sentry",
        label: "Critical metric alerts",
        events: ["metric_alert.critical"],
      };
      const create = (next: Record<string, unknown>, toolCallId: string) =>
        execute(
          createAutomationTool(
            appContext,
            automationToolContext(context(appContext)),
            catalog,
          ),
          {
            instruction: "Investigate the alert.",
            trigger: { ...trigger, ...next },
          },
          toolCallId,
        ) as Promise<{
          automation: { id: string; trigger: Record<string, unknown> };
        }>;

      // One value cannot be both selected and skipped.
      await expect(
        create(
          { match: { alert_rule_id: "7" }, exclude: { alert_rule_id: "7" } },
          "conflict",
        ),
      ).rejects.toThrow(
        'Filter "alert_rule_id" cannot both select and exclude "7".',
      );
      const created = await create(
        { exclude: { alert_rule_id: "231322", projects: ["Self-Hosted"] } },
        "skip-self-hosted",
      );
      expect(created.automation.trigger["exclude"]).toEqual({
        alert_rule_id: "231322",
        projects: ["self-hosted"],
      });

      let key = 0;
      const ingest = (data: Record<string, unknown>) =>
        ingestEventAutomations(
          appContext,
          {
            eventKey: `sentry:alert-${(key += 1)}`,
            eventType: "metric_alert.critical",
            occurredAtMs: Date.now(),
            namespace: "sentry",
            identifier: `metric-alert:sentry/${String(data["alertRuleId"] ?? "1")}`,
            trustedSummary: "A metric alert is critical.",
            data,
          },
          { queue, teamId },
        ).then((result) => result.dispatched);
      // Any one exclude filter is enough to skip.
      expect(await ingest({ alertRuleId: "231322", projects: ["api"] })).toBe(
        0,
      );
      // A list value is skipped only when every entry is excluded.
      expect(
        await ingest({ alertRuleId: "8", projects: ["self-hosted"] }),
      ).toBe(0);
      expect(
        await ingest({ alertRuleId: "8", projects: ["self-hosted", "api"] }),
      ).toBe(1);
      // An event without the field still runs.
      expect(await ingest({ projects: ["self-hosted", "api"] })).toBe(1);

      // Null removes one exclude filter and keeps the other.
      const updated = (await execute(
        createUpdateAutomationTool(
          appContext,
          automationToolContext(context(appContext)),
          catalog,
        ),
        {
          automation_id: created.automation.id,
          trigger: { ...trigger, exclude: { projects: null } },
        },
        "drop-project-exclude",
      )) as { automation: { trigger: Record<string, unknown> } };
      expect(updated.automation.trigger["exclude"]).toEqual({
        alert_rule_id: "231322",
      });
      expect(
        await ingest({ alertRuleId: "8", projects: ["self-hosted"] }),
      ).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
