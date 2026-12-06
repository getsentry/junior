import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  setConversationSpaceBodySchema,
  setConversationSpaceResponseSchema,
} from "../schema/space";
import { setConversationSpaceForViewer } from "../space";
import { conversationIdInput } from "./inputs";

/** Put one root Conversation in a Space, or make it a one-off. */
export const setConversationSpaceOperation = defineOperation({
  name: "setConversationSpace",
  description:
    "Put one of your top-level conversations in a Space, or pass null to take it out of its Space. You must be a member of the Space that it joins and of the Space that it leaves. Only a public conversation can join a Space. Its child conversations move with it.",
  input: setConversationSpaceBodySchema.extend(conversationIdInput),
  output: setConversationSpaceResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    setConversationSpaceForViewer(services.app, viewer, conversationId, body),
  api: { method: "PUT", path: "/api/conversations/:conversationId/space" },
  mcp: { title: "Set conversation Space", scope: "conversations:manage" },
});
