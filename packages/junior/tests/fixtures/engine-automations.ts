import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { upsertIdentity } from "@/chat/identities/sql";
import type { AutomationTask } from "@/db/automation-task";
import {
  readScheduledAutomation,
  saveScheduledAutomation,
} from "@/automations/schedules/tasks";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { juniorThreads } from "@/db/schema/threads";
import { TEST_CHANNEL_ID, TEST_USER_ID } from "./slack/factories/ids";

export function engineAutomations({
  app,
  heartbeat,
  slackTeamId,
  webRequest,
}: {
  app: AppContext;
  heartbeat: () => Promise<void>;
  slackTeamId: string;
  webRequest: (path: string, init: RequestInit) => Promise<Response>;
}) {
  return {
    scheduledRunDue: async (
      task: string | AutomationTask,
      {
        alsoTo = [],
        postsNothing = false,
        repeats = false,
      }: {
        alsoTo?: string[];
        postsNothing?: boolean;
        repeats?: boolean;
      } = {},
    ): Promise<string> => {
      const creator = await upsertIdentity(app, app.sql, {
        kind: "user",
        provider: "slack",
        providerTenantId: slackTeamId,
        providerSubjectId: TEST_USER_ID,
      });
      const destination = {
        platform: "slack",
        teamId: slackTeamId,
        channelId: TEST_CHANNEL_ID,
      } as const;
      const dueAtMs = Date.now() - 1000;
      const id = `sched_parity_${randomUUID()}`;
      await saveScheduledAutomation(app, app.sql.db(), {
        id,
        conversationAccess: { audience: "channel", visibility: "public" },
        createdAtMs: dueAtMs,
        createdBy: { slackUserId: TEST_USER_ID },
        creatorIdentityId: creator.id,
        credentialMode: "system",
        destination,
        outcomes: postsNothing
          ? []
          : [
              { action: "send_message", destination },
              ...alsoTo.map((channelId) => ({
                action: "send_message" as const,
                destination: { ...destination, channelId },
              })),
            ],
        nextRunAtMs: dueAtMs,
        schedule: repeats
          ? {
              description: "Daily",
              kind: "recurring",
              recurrence: {
                frequency: "daily",
                interval: 1,
                startDate: "2026-01-01",
                time: { hour: 9, minute: 0 },
              },
              timezone: "UTC",
            }
          : { description: "Once", kind: "one_off", timezone: "UTC" },
        status: "active",
        task:
          typeof task === "string"
            ? { kind: "instruction", instruction: task }
            : task,
        updatedAtMs: dueAtMs,
      });
      await heartbeat();
      return id;
    },
    automationStatus: async (id: string) =>
      (await readScheduledAutomation(app.sql.db(), id))?.status,
    automationRuns: async (automationId: string) =>
      await app.sql
        .db()
        .select({
          status: juniorAutomationRuns.status,
          resultMessageTs: juniorAutomationRuns.resultMessageTs,
          errorMessage: juniorAutomationRuns.errorMessage,
        })
        .from(juniorAutomationRuns)
        .where(eq(juniorAutomationRuns.automationId, automationId)),
    stopAutomationRun: async (automationId: string) => {
      const [run] = await app.sql
        .db()
        .update(juniorThreads)
        .set({ visibility: "public" })
        .from(juniorAutomationRuns)
        .where(
          and(
            eq(juniorAutomationRuns.automationId, automationId),
            eq(juniorAutomationRuns.threadId, juniorThreads.threadId),
          ),
        )
        .returning({ threadId: juniorThreads.threadId });
      if (!run) throw new Error("The Automation run has no Thread");
      const path = `/api/threads/${encodeURIComponent(run.threadId)}`;
      await webRequest(`${path}/participants/me`, { method: "PUT" });
      await webRequest(`${path}/stop`, { method: "POST" });
    },
    automationRunThreads: async (automationId: string) =>
      (
        await app.sql
          .db()
          .select({ threadId: juniorAutomationRuns.threadId })
          .from(juniorAutomationRuns)
          .where(eq(juniorAutomationRuns.automationId, automationId))
      ).flatMap((row) => (row.threadId ? [row.threadId] : [])),
  };
}
