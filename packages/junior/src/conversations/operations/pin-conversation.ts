import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  pinConversationBodySchema,
  pinConversationResponseSchema,
} from "../schema/pin";
import { pinConversation } from "../pin";
import { conversationIdInput } from "./inputs";

/** Pin or unpin one top-level Conversation for the viewer. */
export const pinConversationOperation = defineOperation({
  name: "pinConversation",
  description:
    "Pin one of your top-level conversations, or unpin it. A child conversation cannot be pinned or unpinned; it uses the pin of its root. A pin applies only to you, restores an archived conversation, and keeps auto-archive from archiving it.",
  input: pinConversationBodySchema.extend(conversationIdInput),
  output: pinConversationResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    pinConversation(services.app, viewer, conversationId, body),
  api: { method: "PATCH", path: "/api/conversations/:conversationId/pin" },
  mcp: { title: "Pin conversation", scope: "conversations:manage" },
});
