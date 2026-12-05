// The engine fixture's Automations: a Scheduled automation that comes due,
// and the run state that its dashboard pages read.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { upsertIdentity } from "@/chat/identities/sql";
import type { AutomationTask } from "@/chat/automations/task";
import {
  readScheduledAutomation,
  saveScheduledAutomation,
} from "@/chat/scheduled-automations/tasks";
import { juniorAutomationRuns } from "@/db/schema/automation-runs";
import { TEST_CHANNEL_ID, TEST_USER_ID } from "./slack/factories/ids";

/** The Automation helpers of an engine fixture's deployed app. */
export function engineAutomations({
  app,
  heartbeat,
  slackTeamId,
}: {
  app: AppContext;
  heartbeat: () => Promise<void>;
  slackTeamId: string;
}) {
  return {
    /**
     * The person's one-off Scheduled automation, which posts to the
     * fixture's channel and then to each channel of `alsoTo`, comes due on
     * the heartbeat route. A string is an instruction task. With
     * `postsNothing`, it has no outcomes. Returns its id.
     */
    scheduledRunDue: async (
      task: string | AutomationTask,
      {
        alsoTo = [],
        postsNothing = false,
      }: { alsoTo?: string[]; postsNothing?: boolean } = {},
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
        schedule: { description: "Once", kind: "one_off", timezone: "UTC" },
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
    /** An Automation's status, as its dashboard page shows it. */
    automationStatus: async (id: string) =>
      (await readScheduledAutomation(app.sql.db(), id))?.status,
    /** An Automation's runs, as its dashboard page lists them. */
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
    /** The Conversation of each of an Automation's runs. */
    automationRunConversations: async (automationId: string) =>
      (
        await app.sql
          .db()
          .select({ conversationId: juniorAutomationRuns.conversationId })
          .from(juniorAutomationRuns)
          .where(eq(juniorAutomationRuns.automationId, automationId))
      ).flatMap((row) => (row.conversationId ? [row.conversationId] : [])),
  };
}
