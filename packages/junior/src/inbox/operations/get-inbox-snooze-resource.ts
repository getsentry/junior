import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { viewerSnoozeResource } from "@/inbox/snoozes/subject";
import { throwApiError } from "@/api/http";
import { defineOperation, readAnnotations } from "@/api/operation";
import {
  inboxSnoozeResourceQuerySchema,
  inboxSnoozeResourceSchema,
} from "@/inbox/snoozes/schema";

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
