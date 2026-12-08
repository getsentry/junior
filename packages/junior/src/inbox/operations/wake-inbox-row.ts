import * as z from "zod";
import { unsnoozeViewerRow } from "@/inbox/snoozes/viewer";
import { defineOperation, writeAnnotations } from "@/api/operation";
import { inboxSnoozeSubjectSchema } from "@/inbox/snoozes/schema";

/**
 * Wake one Inbox row now. A row with no snooze of the viewer does not
 * change.
 */
export const wakeInboxRowOperation = defineOperation({
  name: "wakeInboxRow",
  description: "Show the snoozed items of one inbox row to you again now.",
  input: inboxSnoozeSubjectSchema,
  output: z.object({}).strict(),
  annotations: writeAnnotations,
  run: async (viewer, subject, { app }) => {
    await unsnoozeViewerRow(app, viewer, subject);
    return {};
  },
  api: { method: "DELETE", path: "/api/inbox/snoozes", status: 204 },
});
