import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  setConversationSpaceResponseSchema,
  setConversationSpaceRootBodySchema,
} from "../schema/space";
import { setConversationSpaceRootForViewer } from "../space";
import { conversationIdInput } from "./inputs";

/** Make one root Conversation a Space, or turn its Space back. */
export const setConversationSpaceRootOperation = defineOperation({
  name: "setConversationSpaceRoot",
  description:
    "Make one of your top-level conversations that is in no Space the root of a new Space, or turn a Space's root back into a plain conversation. A new Space keeps the conversation's visibility, and its participants become the Space's members. Turning a Space back deletes the Space's instructions and configuration. The conversation and its child conversations stay. Returns the conversation's Space after the change.",
  input: setConversationSpaceRootBodySchema.extend(conversationIdInput),
  output: setConversationSpaceResponseSchema,
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: (viewer, { conversationId, ...body }, services) =>
    setConversationSpaceRootForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: { method: "PUT", path: "/api/conversations/:conversationId/space-root" },
  mcp: { title: "Set conversation Space root", scope: "conversations:manage" },
});
