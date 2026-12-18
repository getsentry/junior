import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { throwApiError } from "@/api/http";
import {
  defineOperation,
  readAnnotations,
  type SignedInOperation,
  writeAnnotations,
} from "@/api/operation";
import { readApnsConfig } from "@/chat/notifications/apns";
import { readThreadAccessFromSql } from "@/threads/access";
import { threadIdInput } from "@/threads/operations/inputs";
import { apnsTokenBodySchema } from "@/api/schema/notification";
import { savePushToken } from "@/chat/notifications/store";
import { automationIdInput } from "@/automations/operations/agent-tool";
import { resolveViewerTaskCandidate } from "@/automations/read";
import { pushLiveActivityState, startLiveActivities } from "./push";
import {
  automationLiveActivitySchema,
  liveActivitySettingsSchema,
  threadLiveActivitySchema,
  type ThreadLiveActivity,
} from "./schema";
import {
  readFollow,
  readPinnedThreadsSetting,
  readPinnedTracking,
  savePinnedThreadsSetting,
  setFollow,
} from "./store";

const liveActivityResponseSchema = z.object(threadIdInput).strict();

async function requireThread(
  app: Pick<AppContext, "sql">,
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
  app: Pick<AppContext, "sql">,
  viewer: User,
  id: string,
): Promise<void> {
  if (!(await resolveViewerTaskCandidate(app, viewer, id))) {
    throwApiError(404, "Automation was not found.");
  }
}

async function readThreadLiveActivity(
  app: Pick<AppContext, "sql">,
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
    "Send the status of one Thread to a Live Activity on an Apple device until its work ends.",
  input: apnsTokenBodySchema.omit({ kind: true }).extend(threadIdInput),
  output: liveActivityResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { threadId, ...activity }, { app }) => {
    if (!readApnsConfig(app)) {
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
  run: async (viewer, { threadId, enabled }, { app }) => {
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
    "Read whether Live Activities on your Apple devices show the work of your pinned Threads.",
  input: z.object({}),
  output: liveActivitySettingsSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => ({
    pinnedThreads: await readPinnedThreadsSetting(app.sql.db(), viewer.id),
  }),
  api: { method: "GET", path: "/api/live-activities/settings" },
});

export const saveLiveActivitySettingsOperation = defineOperation({
  name: "saveLiveActivitySettings",
  description:
    "Choose whether Live Activities on your Apple devices show the work of your pinned Threads.",
  input: liveActivitySettingsSchema,
  output: liveActivitySettingsSchema,
  annotations: writeAnnotations,
  run: async (viewer, { pinnedThreads }, { app }) => {
    await savePinnedThreadsSetting(
      app.sql.db(),
      viewer.id,
      pinnedThreads,
      Date.now(),
    );
    return { pinnedThreads };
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
