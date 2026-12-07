import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  reorderPinnedConversationsBodySchema,
  reorderPinnedConversationsResponseSchema,
} from "../schema/pin";
import { reorderPinnedConversations } from "../pin";

/** Set the order of the viewer's pinned Conversations. */
export const reorderPinnedConversationsOperation = defineOperation({
  name: "reorderPinnedConversations",
  description: "Set the order of your pinned conversations.",
  input: reorderPinnedConversationsBodySchema,
  output: reorderPinnedConversationsResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, body, services) =>
    reorderPinnedConversations(services.app, viewer, body),
  api: { method: "PUT", path: "/api/conversations/pin-order" },
});
