import * as z from "zod";
import { clearInboxWakeReasons } from "@/inbox/snoozes/store";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { inboxSnoozeWakesClearSchema } from "@/inbox/snoozes/schema";

/**
 * Clear why the viewer's items woke, because the viewer opened them. Only
 * the viewer's own snoozes change.
 */
export const clearInboxWakesOperation = defineOperation({
  name: "clearInboxWakes",
  description: "Clear why your snoozed inbox items woke, after you open them.",
  input: inboxSnoozeWakesClearSchema,
  output: z.object({}).strict(),
  annotations: writeAnnotations,
  run: async (viewer, { inboxItemIds }, { app }) => {
    await clearInboxWakeReasons(app.sql.db(), {
      inboxItemIds,
      userId: viewer.id,
    });
    return {};
  },
  api: { method: "DELETE", path: "/api/inbox/snoozes/wakes", status: 204 },
});
