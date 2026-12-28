import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type { NotificationsContext } from "@/chat/notifications/context";
import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import { throwApiError } from "@/operations/http";
import {
  defineOperation,
  readAnnotations,
  type SignedInOperation,
  writeAnnotations,
  type OperationServices,
} from "@/operations/operation";
import { readThreadAccessFromSql } from "@/threads/access";
import { threadIdInput } from "@/threads/operations/inputs";
import { apnsTokenSchema } from "@/chat/apns-token";
import { savePushToken } from "@/chat/notifications/store";
import { createVercelPluginTaskSender } from "@/chat/plugins/task-queue";
import { createPluginTaskStarter } from "@/chat/plugin-hooks/task-start";
import { mapBounded } from "@/fan-out";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import {
  pushLiveActivityState,
  startLiveActivities,
} from "@/chat/notifications/live-activities/push";
import { startReasoningUpdates } from "@/chat/notifications/live-activities/reasoning-task";
import {
  LIVE_ACTIVITIES_REGISTRATION_NAME,
  liveActivitiesRegistration,
} from "@/chat/notifications/live-activities/registration";
import {
  automationLiveActivitySchema,
  liveActivitySettingsBodySchema,
  liveActivitySettingsSchema,
  threadLiveActivitySchema,
  type ThreadLiveActivity,
} from "@/chat/notifications/live-activities/schema";
import {
  readFollow,
  readLiveActivitySettings,
  readPinnedTracking,
  saveLiveActivitySettings,
  setFollow,
} from "@/chat/notifications/live-activities/store";

const automationIdInput = {
  id: z.string().min(1).describe("Automation id, from searchAutomations."),
};

const liveActivityResponseSchema = z.object(threadIdInput).strict();

async function requireThread(
  app: Pick<BaseContext, "sql">,
  viewer: User,
  threadId: string,
): Promise<void> {
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [threadId],
    viewer,
  );
  if (!access.get(threadId)?.canViewPrivateContent) {
    throwApiError(404, "Thread not found.");
  }
}

async function requireAutomation(
  app: CoreHooksContext,
  viewer: User,
  id: string,
): Promise<void> {
  const views = await mapBounded(
    app.coreRegistrations,
    async ({ coreHooks }) =>
      await coreHooks?.automations?.canView?.({ automationId: id, viewer }),
  );
  if (!views.includes(true)) {
    throwApiError(404, "Automation was not found.");
  }
}

async function readThreadLiveActivity(
  app: Pick<BaseContext, "sql">,
  viewer: User,
  threadId: string,
): Promise<ThreadLiveActivity> {
  const db = app.sql.db();
  const [enabled, pinned] = await Promise.all([
    readFollow(db, viewer.id, { threadId }),
    readPinnedTracking(db, viewer.id, threadId),
  ]);
  return { enabled, pinned };
}

export const startLiveActivityOperation = defineOperation({
  name: "startLiveActivity",
  description:
    "Send the status and latest reasoning of one Thread to a Live Activity on an Apple device until its work ends.",
  input: apnsTokenSchema.extend(threadIdInput),
  output: liveActivityResponseSchema,
  annotations: writeAnnotations,
  run: async (
    viewer,
    { threadId, ...activity },
    { app }: OperationServices<EngineAppContext & NotificationsContext>,
  ) => {
    if (!app.apns) {
      throwApiError(503, "Apple push notifications are not configured.");
    }
    await requireThread(app, viewer, threadId);
    await savePushToken(
      app.sql.db(),
      viewer.id,
      { ...activity, kind: "apns_live_activity", threadId },
      Date.now(),
    );
    await pushLiveActivityState(app, threadId, { userId: viewer.id });
    await startReasoningUpdates(
      createPluginTaskStarter({
        plugin: LIVE_ACTIVITIES_REGISTRATION_NAME,
        send: createVercelPluginTaskSender(app),
        tasks: liveActivitiesRegistration(app).tasks,
      }),
      { threadId },
    );
    return { threadId };
  },
  api: { method: "POST", path: "/api/threads/:threadId/live-activities" },
});

export const getThreadLiveActivityOperation = defineOperation({
  name: "getThreadLiveActivity",
  description:
    "Read whether a Live Activity on your Apple devices shows the work of one Thread.",
  input: z.object(threadIdInput),
  output: threadLiveActivitySchema,
  annotations: readAnnotations,
  run: async (viewer, { threadId }, { app }) => {
    await requireThread(app, viewer, threadId);
    return await readThreadLiveActivity(app, viewer, threadId);
  },
  api: { method: "GET", path: "/api/threads/:threadId/live-activity" },
});

export const setThreadLiveActivityOperation = defineOperation({
  name: "setThreadLiveActivity",
  description:
    "Show the work of one Thread in a Live Activity on your Apple devices, or stop.",
  input: z.object({ ...threadIdInput, enabled: z.boolean() }),
  output: threadLiveActivitySchema,
  annotations: writeAnnotations,
  run: async (
    viewer,
    { threadId, enabled },
    { app }: OperationServices<EngineAppContext & NotificationsContext>,
  ) => {
    await requireThread(app, viewer, threadId);
    await setFollow(app.sql.db(), viewer.id, { threadId }, enabled, Date.now());
    const result = await readThreadLiveActivity(app, viewer, threadId);
    if (enabled) {
      await startLiveActivities(app, threadId);
    } else if (!result.pinned) {
      await pushLiveActivityState(app, threadId, {
        end: true,
        userId: viewer.id,
      });
    }
    return result;
  },
  api: { method: "PUT", path: "/api/threads/:threadId/live-activity" },
});

export const getAutomationLiveActivityOperation = defineOperation({
  name: "getAutomationLiveActivity",
  description:
    "Read whether a Live Activity on your Apple devices shows each run of one automation.",
  input: z.object(automationIdInput),
  output: automationLiveActivitySchema,
  annotations: readAnnotations,
  run: async (viewer, { id }, { app }) => {
    await requireAutomation(app, viewer, id);
    return {
      enabled: await readFollow(app.sql.db(), viewer.id, { automationId: id }),
    };
  },
  api: { method: "GET", path: "/api/automations/:id/live-activity" },
});

export const setAutomationLiveActivityOperation = defineOperation({
  name: "setAutomationLiveActivity",
  description:
    "Show each run of one automation in a Live Activity on your Apple devices, or stop.",
  input: z.object({ ...automationIdInput, enabled: z.boolean() }),
  output: automationLiveActivitySchema,
  annotations: writeAnnotations,
  run: async (viewer, { id, enabled }, { app }) => {
    await requireAutomation(app, viewer, id);
    await setFollow(
      app.sql.db(),
      viewer.id,
      { automationId: id },
      enabled,
      Date.now(),
    );
    return { enabled };
  },
  api: { method: "PUT", path: "/api/automations/:id/live-activity" },
});

export const getLiveActivitySettingsOperation = defineOperation({
  name: "getLiveActivitySettings",
  description:
    "Read your Live Activity settings: whether they show your pinned Threads, and after how many minutes with no update they show as stale.",
  input: z.object({}),
  output: liveActivitySettingsSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) =>
    await readLiveActivitySettings(app.sql.db(), viewer.id),
  api: { method: "GET", path: "/api/live-activities/settings" },
});

export const saveLiveActivitySettingsOperation = defineOperation({
  name: "saveLiveActivitySettings",
  description:
    "Change your Live Activity settings: whether they show your pinned Threads, and after how many minutes with no update they show as stale.",
  input: liveActivitySettingsBodySchema,
  output: liveActivitySettingsSchema,
  annotations: writeAnnotations,
  run: async (viewer, settings, { app }) => {
    const db = app.sql.db();
    await saveLiveActivitySettings(db, viewer.id, settings, Date.now());
    return await readLiveActivitySettings(db, viewer.id);
  },
  api: { method: "PUT", path: "/api/live-activities/settings" },
});

export const liveActivityOperations: readonly SignedInOperation[] = [
  startLiveActivityOperation,
  getThreadLiveActivityOperation,
  setThreadLiveActivityOperation,
  getAutomationLiveActivityOperation,
  setAutomationLiveActivityOperation,
  getLiveActivitySettingsOperation,
  saveLiveActivitySettingsOperation,
];
