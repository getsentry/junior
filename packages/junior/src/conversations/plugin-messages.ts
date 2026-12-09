import type {
  PluginWebMessage,
  PluginWebMessageResult,
  PluginWebMessages,
} from "@sentry/junior-plugin-api";
import { HTTPException } from "hono/http-exception";
import { inputFileSchema } from "@/chat/attachments/input";
import { createAttachmentUpload } from "@/chat/attachments/uploads";
import type { AppContext } from "@/app/context-types";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import {
  appendConversationMessageForViewer,
  requireWebMessageConversation,
} from "./create";

type PluginMessageApp = Pick<
  AppContext,
  | "attachmentStorage"
  | "config"
  | "plugins"
  | "queue"
  | "slackAdapter"
  | "slackUsers"
  | "sql"
  | "state"
  | "stores"
>;

async function send(
  app: PluginMessageApp,
  queue: ConversationWorkQueue,
  input: PluginWebMessage,
): Promise<PluginWebMessageResult> {
  const viewer = await resolveViewerUser(app, input.userEmail);
  if (!viewer) {
    return { error: "Sign in to the dashboard again.", status: "rejected" };
  }
  const storage = app.attachmentStorage;
  const conversationId = await requireWebMessageConversation(
    app,
    viewer,
    input.conversationId,
    input.idempotencyKey,
  );
  const uploadIds: string[] = [];
  // One file at a time: each body is a live download, so this keeps one
  // provider stream open at once.
  for (const file of input.files) {
    const checked = inputFileSchema.safeParse({
      bytes: file.bytes,
      contentType: file.contentType,
      filename: file.filename,
    });
    if (!checked.success) {
      // oxlint-disable-next-line no-await-in-loop -- Close the stream that will not be read.
      await file.body.cancel();
      return {
        error: `${file.filename} is empty or too large to attach.`,
        status: "rejected",
      };
    }
    // oxlint-disable-next-line no-await-in-loop -- One provider stream at a time, as above.
    const upload = await createAttachmentUpload({
      db: app.sql,
      file: checked.data,
      scope: {
        conversationId,
        idempotencyKey: input.idempotencyKey,
        userId: viewer.id,
      },
      storage,
    });
    // oxlint-disable-next-line no-await-in-loop -- One provider stream at a time, as above.
    await storage.put({
      body: file.body,
      bytes: checked.data.bytes,
      contentType: checked.data.contentType,
      key: upload.storageKey,
    });
    uploadIds.push(upload.id);
  }
  const accepted = await appendConversationMessageForViewer(
    app,
    viewer,
    conversationId,
    {
      idempotencyKey: input.idempotencyKey,
      message: input.message,
      uploadIds,
    },
    { attachmentStorage: storage, queue },
    // Like a dashboard send, it steers the running Turn.
    "interrupt",
  );
  return { status: accepted.status };
}

/**
 * Let plugin routes send a dashboard Message for the signed-in person.
 *
 * It runs the same checks as `sendConversationMessage`. A request error from
 * those checks comes back as `rejected`, so the plugin page can show it.
 */
export function createPluginWebMessages(
  app: PluginMessageApp,
  queue: () => ConversationWorkQueue,
): PluginWebMessages {
  return {
    async send(input) {
      try {
        return await send(app, queue(), input);
      } catch (error) {
        if (error instanceof HTTPException && error.status < 500) {
          return { error: error.message, status: "rejected" };
        }
        throw error;
      }
    },
  };
}
