import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  conversationDeliveryBodySchema,
  conversationDeliveryResponseSchema,
} from "../schema/delivery";
import { setConversationDeliveryForViewer } from "../delivery";
import { conversationIdInput } from "./inputs";

/** Pause or resume Slack Delivery of one Conversation. */
export const setConversationDeliveryOperation = defineOperation({
  name: "setConversationDelivery",
  description:
    "Pause or resume the Slack replies of one of your conversations. Returns the new state.",
  input: conversationDeliveryBodySchema.extend(conversationIdInput),
  output: conversationDeliveryResponseSchema,
  annotations: writeAnnotations,
  run: (viewer, { conversationId, ...body }, services) =>
    setConversationDeliveryForViewer(
      services.app,
      viewer,
      conversationId,
      body,
    ),
  api: {
    method: "PATCH",
    path: "/api/conversations/:conversationId/delivery",
  },
});
