import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { describe, expect, test } from "vitest";
import { savePushToken } from "@/chat/notifications/store";
import { recordAutomationExecution } from "@/automations/execution-stats";
import { migrateSchema } from "@/threads/sql/migrations";
import { createSqlStore } from "@/threads/sql/store";
import { resolveViewerUserFromSql } from "@/chat/identities/viewer";
import { saveScheduledAutomation } from "@/automations/schedules/tasks";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { juniorAutomations } from "@/db/schema/automations";
import { createConfiguredJuniorSqlFixture } from "../fixtures/sql";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";
import { mswServer } from "../msw/server";

const testApp = useAppContext();

describe("Automation last run", () => {
  test("a run outcome and the last run pointer commit together, and then reload the creator's widgets", async () => {
    const app = patchConfig(testApp(), {
      apns: {
        keyId: "KEY1234567",
        privateKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" })
          .privateKey.export({ format: "pem", type: "pkcs8" })
          .toString(),
        teamId: "TEAM123456",
      },
    });
    const widgetToken = "cd".repeat(32);
    const widgetTopics: (string | null)[] = [];
    mswServer.use(
      http.post(
        `https://api.sandbox.push.apple.com/3/device/${widgetToken}`,
        ({ request }) => {
          widgetTopics.push(request.headers.get("apns-topic"));
          return new HttpResponse(null, { status: 200 });
        },
      ),
    );
    const fixture = createConfiguredJuniorSqlFixture(app);
    try {
      await migrateSchema(fixture.sql);
      const destination = {
        channelId: "C123",
        platform: "slack" as const,
        teamId: "T123",
      };
      await createSqlStore(fixture.sql, testApp().state).recordActivity({
        actor: {
          email: "viewer@example.com",
          platform: "slack",
          slackUserId: "U123",
          teamId: "T123",
        },
        threadId: "slack:C123:last-run",
        destination,
        title: "Seed",
        visibility: "public",
      });
      const user = await resolveViewerUserFromSql(
        testApp(),
        fixture.sql.db(),
        "viewer@example.com",
      );
      const nowMs = Date.now();
      await savePushToken(
        fixture.sql.db(),
        user!.id,
        {
          bundleId: "io.sentry.junior",
          environment: "development",
          kind: "apns_widget",
          token: widgetToken,
        },
        nowMs,
      );
      await saveScheduledAutomation(testApp(), fixture.sql.db(), {
        id: "sched_last_run",
        conversationAccess: { audience: "channel", visibility: "public" },
        createdAtMs: nowMs - 60_000,
        createdBy: { slackUserId: "U123" },
        creatorIdentityId: user!.identities.find(
          (identity) => identity.provider === "slack",
        )!.id,
        credentialMode: "creator",
        destination,
        nextRunAtMs: nowMs + 60_000,
        outcomes: [],
        schedule: {
          description: "",
          kind: "recurring",
          recurrence: {
            frequency: "daily",
            interval: 1,
            startDate: new Date(nowMs).toISOString().slice(0, 10),
            time: { hour: 12, minute: 0 },
          },
          timezone: "UTC",
        },
        status: "active",
        task: { kind: "instruction", instruction: "Post the daily digest." },
        updatedAtMs: nowMs,
      });
      const state = async () => {
        const db = fixture.sql.db();
        const [automation] = await db
          .select({ lastRunId: juniorAutomations.lastRunId })
          .from(juniorAutomations)
          .where(eq(juniorAutomations.id, "sched_last_run"));
        const runs = await db
          .select({ id: juniorAutomationRuns.id })
          .from(juniorAutomationRuns)
          .where(eq(juniorAutomationRuns.automationId, "sched_last_run"));
        return {
          lastRunId: automation!.lastRunId,
          runs: runs.map((run) => run.id),
        };
      };
      const record = async () =>
        await recordAutomationExecution(app, "sched_last_run", {
          executionId: "run-1",
          nowMs,
          status: "failed",
        });

      await fixture.sql.query(
        `create function fail_last_run() returns trigger language plpgsql as $$ begin raise exception 'last run write failed'; end $$`,
      );
      await fixture.sql.query(
        `create trigger fail_last_run before update of last_run_id on junior_automations for each row execute function fail_last_run()`,
      );
      await record();
      expect(await state()).toEqual({ lastRunId: null, runs: [] });
      expect(widgetTopics).toEqual([]);

      await fixture.sql.query(
        `drop trigger fail_last_run on junior_automations`,
      );
      await record();
      expect(await state()).toEqual({ lastRunId: "run-1", runs: ["run-1"] });
      expect(widgetTopics).toEqual(["io.sentry.junior.push-type.widgets"]);
    } finally {
      await fixture.close();
    }
  });
});
