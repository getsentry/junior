import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  reorderPinnedThreadsBodySchema,
  reorderPinnedThreadsResponseSchema,
} from "../schema/pin";
import { reorderPinnedThreads } from "../pin";

/** Set the order of the viewer's pinned Conversations. */
export const reorderPinnedThreadsOperation = defineOperation({
  name: "reorderPinnedConversations",
  description: "Set the order of your pinned conversations.",
  input: reorderPinnedThreadsBodySchema,
  output: reorderPinnedThreadsResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, body, services) =>
    reorderPinnedThreads(services.app, viewer, body),
  api: { method: "PUT", path: "/api/conversations/pin-order" },
});
