import { defineOperation, writeAnnotations } from "@/operations/operation";
import { readSentMessageFollowUp } from "@/threads/operations/mcp-thread";
import { createThreadBodySchema } from "../schema/create";
import { createThreadForViewer } from "@/threads/actions/create";
import { MESSAGE_BODY_LIMIT, sentThreadMessageSchema } from "./inputs";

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
      ...(await readSentMessageFollowUp(services.app, viewer, accepted, -1)),
    };
  },
  api: {
    method: "POST",
    path: "/api/threads",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});
