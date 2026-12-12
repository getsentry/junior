import { defineOperation, writeAnnotations } from "@/api/operation";
import { readSentMessageFollowUp } from "@/api/mcp/thread";
import { createThreadMessageBodySchema } from "../schema/create";
import { appendThreadMessageForViewer } from "../create";
import { readThreadLastEventSeq } from "../event-page";
import {
  threadIdInput,
  MESSAGE_BODY_LIMIT,
  sentThreadMessageSchema,
} from "./inputs";

/** Send the viewer's Message to one Conversation. */
export const sendThreadMessageOperation = defineOperation({
  name: "sendThreadMessage",
  description:
    "Send a message to one of your conversations. Returns the accepted message, the messages that no turn has read yet, and a `cursor` to read the reply from.",
  input: createThreadMessageBodySchema.extend(threadIdInput),
  output: sentThreadMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, { threadId: conversationId, ...body }, services) => {
    // Read the position before the send, so the reply always comes after it.
    const lastSeq = await readThreadLastEventSeq(
      services.app.sql,
      conversationId,
    );
    const accepted = await appendThreadMessageForViewer(
      services.app,
      viewer,
      conversationId,
      body,
      services,
      // A dashboard message steers the running Turn, like a Slack mention.
      "interrupt",
    );
    return {
      ...accepted,
      ...(await readSentMessageFollowUp(
        services.app,
        viewer,
        accepted,
        lastSeq,
      )),
    };
  },
  api: {
    method: "POST",
    path: "/api/threads/:threadId/messages",
    bodyLimit: MESSAGE_BODY_LIMIT,
  },
});
