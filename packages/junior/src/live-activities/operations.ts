import { throwApiError } from "@/api/http";
import {
  defineOperation,
  type SignedInOperation,
  writeAnnotations,
} from "@/api/operation";
import { readApnsConfig } from "@/chat/notifications/apns";
import { logInfo } from "@/chat/logging";
import { readThreadAccessFromSql } from "@/threads/access";
import { threadIdInput } from "@/threads/operations/inputs";
import { apnsDeviceBodySchema } from "@/api/schema/notification";
import { liveActivityResponseSchema } from "./schema";
import { saveLiveActivity } from "./store";

export const startLiveActivityOperation = defineOperation({
  name: "startLiveActivity",
  description:
    "Send the status of one Thread to a Live Activity on an Apple device until its work ends.",
  input: apnsDeviceBodySchema.extend(threadIdInput),
  output: liveActivityResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { threadId, ...activity }, { app }) => {
    if (!readApnsConfig(app)) {
      throwApiError(503, "Apple push notifications are not configured.");
    }
    const db = app.sql.db();
    const access = await readThreadAccessFromSql(db, [threadId], viewer);
    if (!access.get(threadId)?.canViewPrivateContent) {
      throwApiError(404, "Thread not found.");
    }
    await saveLiveActivity(db, {
      ...activity,
      nowMs: Date.now(),
      threadId,
      userId: viewer.id,
    });
    logInfo("notification.live_activity.started");
    return { threadId };
  },
  api: { method: "POST", path: "/api/threads/:threadId/live-activities" },
});

export const liveActivityOperations: readonly SignedInOperation[] = [
  startLiveActivityOperation,
];
