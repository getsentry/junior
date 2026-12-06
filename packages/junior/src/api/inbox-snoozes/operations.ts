/** Own the operations of the viewer's Inbox snoozes. */
import * as z from "zod";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { clearInboxWakeReasons } from "@/chat/inbox-snoozes/store";
import { viewerSnoozeResource } from "@/chat/inbox-snoozes/subject";
import {
  createViewerSnooze,
  InboxRowNotFoundError,
  InboxSnoozeInputError,
  unsnoozeViewerRow,
} from "@/chat/inbox-snoozes/viewer";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  inboxSnoozeCreateSchema,
  inboxSnoozeResourceQuerySchema,
  inboxSnoozeResourceSchema,
  inboxSnoozeSchema,
  inboxSnoozeSubjectSchema,
  inboxSnoozeWakesClearSchema,
} from "../schema/inbox-snooze";

const readAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

const writeAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: false,
} as const;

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

/**
 * Read the Events of a page that the viewer names for a snooze, such as
 * another pull request. A page that they cannot see is not found.
 */
export const getInboxSnoozeResourceOperation = defineOperation({
  name: "getInboxSnoozeResource",
  description:
    "Read the events of a page, such as a pull request, that a snooze can wait on.",
  input: inboxSnoozeResourceQuerySchema,
  output: inboxSnoozeResourceSchema,
  annotations: readAnnotations,
  run: async (viewer, { url }, { app }) => {
    const resource = await viewerSnoozeResource(
      app,
      viewer,
      buildEventCatalog(app),
      url,
    );
    if (!resource) throwApiError(404, "A snooze cannot wait on this link.");
    return {
      events: [...resource.events],
      namespace: resource.namespace,
      phrases: { ...resource.phrases },
      resourceType: resource.resourceType,
    };
  },
  api: { method: "GET", path: "/api/inbox/snoozes/resource" },
});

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

/** Every Inbox snooze operation. */
export const inboxSnoozeOperations: readonly SignedInOperation[] = [
  snoozeInboxRowOperation,
  getInboxSnoozeResourceOperation,
  wakeInboxRowOperation,
  clearInboxWakesOperation,
];
