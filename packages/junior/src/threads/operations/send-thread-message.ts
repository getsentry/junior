import { defineOperation, writeAnnotations } from "@/operations/operation";
import { readSentMessageFollowUp } from "@/threads/operations/mcp-thread";
import { createThreadMessageBodySchema } from "../schema/create";
import { threadPendingMessageDeliverySchema } from "../schema/pending-messages";
import { appendThreadMessageForViewer } from "@/threads/actions/create";
import { readThreadLastEventSeq } from "../event-page";
import {
  threadIdInput,
  MESSAGE_BODY_LIMIT,
  sentThreadMessageSchema,
} from "./inputs";

export const sendThreadMessageOperation = defineOperation({
  name: "sendThreadMessage",
  description:
    "Send a message to one of your conversations. Returns the accepted message, the messages that no turn has read yet, and a `cursor` to read the reply from.",
  input: createThreadMessageBodySchema.extend({
    ...threadIdInput,
    delivery: threadPendingMessageDeliverySchema
      .default("interrupt")
      .describe(
        "`interrupt` joins the running turn at its next safe step. `defer` waits for it to end.",
      ),
  }),
  output: sentThreadMessageSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, { delivery, threadId, ...body }, services) => {
    const lastSeq = await readThreadLastEventSeq(services.app.sql, threadId);
    const accepted = await appendThreadMessageForViewer(
      services.app,
      viewer,
      threadId,
      body,
      services,
      delivery,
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
