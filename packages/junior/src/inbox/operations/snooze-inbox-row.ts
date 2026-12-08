import {
  createViewerSnooze,
  InboxRowNotFoundError,
  InboxSnoozeInputError,
} from "@/inbox/snoozes/viewer";
import { throwApiError } from "@/api/http";
import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  inboxSnoozeCreateSchema,
  inboxSnoozeSchema,
} from "@/inbox/snoozes/schema";

/** Snooze the open items of one Inbox row for the viewer. */
export const snoozeInboxRowOperation = defineOperation({
  name: "snoozeInboxRow",
  description:
    "Hide the open items of one inbox row from you until a time, until an event, or until each item closes.",
  input: inboxSnoozeCreateSchema,
  output: inboxSnoozeSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, input, { app }) => {
    const { triggers, untilClosed, wakeAt, ...subject } = input;
    try {
      const inboxItemIds = await createViewerSnooze(app, viewer, {
        subject,
        ...(triggers ? { triggers } : undefined),
        ...(untilClosed ? { untilClosed } : undefined),
        ...(wakeAt ? { wakeAtMs: Date.parse(wakeAt) } : undefined),
      });
      return { inboxItemIds };
    } catch (error) {
      if (error instanceof InboxRowNotFoundError) {
        throwApiError(404, error.message, error);
      }
      if (error instanceof InboxSnoozeInputError) {
        throwApiError(400, error.message, error);
      }
      throw error;
    }
  },
  api: { method: "POST", path: "/api/inbox/snoozes", status: 201 },
});
