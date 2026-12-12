import { defineOperation, writeAnnotations } from "@/api/operation";
import { readSentMessageFollowUp } from "@/api/mcp/thread";
import { createThreadBodySchema } from "../schema/create";
import { createThreadForViewer } from "../create";
import { MESSAGE_BODY_LIMIT, sentThreadMessageSchema } from "./inputs";

/** Start a Conversation with the viewer's first Message. */
export const createThreadOperation = defineOperation({
  name: "createThread",
  description:
    "Start a conversation with your first message. Returns the conversation, the accepted message, and a `cursor` to read the reply from.",
  input: createThreadBodySchema,
  output: sentThreadMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, body, services) => {
    const accepted = await createThreadForViewer(
      services.app,
      viewer,
      body,
      services,
    );
    return {
      ...accepted,
      // A new Thread has no events yet.
      ...(await readSentMessageFollowUp(services.app, viewer, accepted, -1)),
    };
  },
  api: {
    method: "POST",
    path: "/api/threads",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});
