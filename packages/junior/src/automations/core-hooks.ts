import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillsContext } from "@/chat/skills-context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { syncAutomationAlerts } from "@/automations/alert-items";
import { recordDispatchOutcome } from "@/automations/dispatch-outcome";
import { ingestEventAutomations } from "@/automations/events/ingest";
import {
  collectEventAutomationMatchKeys,
  findMatchingEventAutomations,
} from "@/automations/events/store";
import { answerAutomationAlert } from "@/automations/alert-answer";
import {
  readThreadSourceTask,
  resolveViewerTaskCandidate,
} from "@/automations/read";
import { INBOX_SUBJECT_KINDS } from "@/inbox-items/subjects";
import { linkAutomationRunThread } from "@/automations/execution-stats";
import { runScheduledAutomationHeartbeat } from "@/automations/schedules/heartbeat";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { logException, logInfo } from "@/chat/logging";
import type { CoreRegistration } from "@/chat/plugin-hooks/core-registration";

export type AutomationHooksApp = Pick<
  BaseContext,
  "config" | "paths" | "queue" | "sql" | "state"
> &
  Pick<ThreadsContext, "stores"> &
  Pick<PluginsContext, "catalog" | "plugins"> &
  SkillsContext &
  SlackWorkspaceContext &
  CoreHooksContext;

export function automationCoreHooks(
  app: AutomationHooksApp,
): NonNullable<CoreRegistration["coreHooks"]> {
  return {
    automations: {
      canView: async ({ automationId, viewer }) =>
        (await resolveViewerTaskCandidate(app, viewer, automationId)) !==
        undefined,
    },
    inboxItems: {
      subject: {
        kind: INBOX_SUBJECT_KINDS.automation,
        answered: async (answer) => await answerAutomationAlert(app, answer),
      },
    },
    threadSource: async (input) => await readThreadSourceTask(app, input),
    async dispatchExpired(dispatch) {
      await recordDispatchOutcome(app, dispatch, "failed");
    },
    async dispatchThreadReady({ source, threadId }) {
      if (
        (source.kind === "scheduled_automation" ||
          source.kind === "event_automation") &&
        source.automationRunId
      ) {
        await linkAutomationRunThread(app, {
          threadId,
          runId: source.automationRunId,
        });
      }
    },
    events: {
      async hasMatch(events) {
        const teamId = await app.slackWorkspace.teamId();
        if (!teamId) return false;
        const matches = await findMatchingEventAutomations(
          app.sql.db(),
          events,
          teamId,
          buildEventCatalog(app),
        );
        return matches.some((matched) => matched.length > 0);
      },
      async matchKeys(input) {
        const teamId = await app.slackWorkspace.teamId();
        if (!teamId) return [];
        return await collectEventAutomationMatchKeys(app.sql.db(), {
          ...input,
          catalog: buildEventCatalog(app),
          teamId,
        });
      },
      async receive(event, author) {
        const teamId = await app.slackWorkspace.teamId();
        if (!teamId) return { startedWork: false };
        const { dispatched } = await ingestEventAutomations(app, event, {
          author,
          teamId,
        });
        return { startedWork: dispatched > 0 };
      },
    },
    async heartbeat(nowMs) {
      try {
        const dispatchCount = await runScheduledAutomationHeartbeat(app, {
          nowMs,
        });
        if (dispatchCount > 0) {
          logInfo("scheduled_automations.heartbeat.dispatched", {
            "app.dispatch.count": dispatchCount,
          });
        }
      } catch (error) {
        logException(error, "scheduled_automations.heartbeat.failed");
      }
      try {
        await syncAutomationAlerts(app, app.sql.db(), nowMs);
      } catch (error) {
        logException(error, "automation_alerts.heartbeat.failed");
      }
    },
  };
}
