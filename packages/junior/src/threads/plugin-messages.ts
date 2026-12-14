import {
  pluginApiRouteRequestContextSchema,
  type PluginWebMessage,
  type PluginWebMessageCheck,
  type PluginWebMessageResult,
  type PluginWebMessages,
  type PluginWebMessageTarget,
  type User,
} from "@sentry/junior-plugin-api";
import { HTTPException } from "hono/http-exception";
import {
  inputFileSchema,
  MAX_INPUT_ATTACHMENTS,
} from "@/chat/attachments/input";
import {
  AttachmentUploadError,
  storeStreamedUpload,
} from "@/chat/attachments/uploads";
import type { AppContext } from "@/app/context-types";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import {
  appendThreadMessageForViewer,
  requireWebMessageThread,
} from "./create";
import { idempotencyKeySchema, MAX_WEB_MESSAGE_CHARS } from "./schema/create";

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

const MAX_FILENAME_LENGTH = 255;

class PluginMessageRejected extends Error {}

/** Read the signed-in person from the route's request context. */
async function requireSender(
  app: PluginMessageApp,
  target: PluginWebMessageTarget,
): Promise<User> {
  const context = pluginApiRouteRequestContextSchema.safeParse(target.context);
  const user = context.success ? context.data.auth.user : undefined;
  const viewer =
    user?.email && user.emailVerified === true
      ? await resolveViewerUser(app, user.email)
      : undefined;
  if (!viewer) {
    throw new PluginMessageRejected("Sign in to the dashboard again.");
  }
  // An empty id would name a new root Thread, which plugin pages never start.
  if (!target.threadId.trim()) {
    throw new PluginMessageRejected("This link names no thread.");
  }
  return viewer;
}

/** Keep the extension when a provider file name is too long to store. */
function storableFilename(filename: string): string {
  const trimmed = filename.trim();
  if (trimmed.length <= MAX_FILENAME_LENGTH) return trimmed;
  const dot = trimmed.lastIndexOf(".");
  const extension =
    dot > 0 && trimmed.length - dot <= 16 ? trimmed.slice(dot) : "";
  return `${trimmed.slice(0, MAX_FILENAME_LENGTH - extension.length)}${extension}`;
}

async function check(
  app: PluginMessageApp,
  target: PluginWebMessageTarget,
): Promise<PluginWebMessageCheck> {
  const viewer = await requireSender(app, target);
  const threadId = await requireWebMessageThread(
    app,
    viewer,
    target.threadId,
    // Unused: the key names only a new root Thread.
    "check",
  );
  const thread = await app.stores.conversations.get({
    conversationId: threadId,
  });
  return {
    status: "ok",
    title: thread?.title,
    visibility: thread?.visibility ?? "private",
  };
}

async function send(
  app: PluginMessageApp,
  queue: ThreadWorkQueue,
  input: PluginWebMessage,
): Promise<PluginWebMessageResult> {
  const viewer = await requireSender(app, input);
  if (
    input.files.length > MAX_INPUT_ATTACHMENTS ||
    input.message.trim().length > MAX_WEB_MESSAGE_CHARS ||
    // oxlint-disable-next-line junior/no-response-schema-parse -- Plugin input edge.
    !idempotencyKeySchema.safeParse(input.idempotencyKey).success
  ) {
    throw new PluginMessageRejected(
      `Send up to ${MAX_INPUT_ATTACHMENTS} files and a message of up to ${MAX_WEB_MESSAGE_CHARS.toLocaleString("en-US")} characters.`,
    );
  }
  const threadId = await requireWebMessageThread(
    app,
    viewer,
    input.threadId,
    input.idempotencyKey,
  );
  const uploadIds: string[] = [];
  // One file at a time: each body is a live download, so this keeps one
  // provider stream open at once.
  for (const file of input.files) {
    const checked = inputFileSchema.safeParse({
      bytes: file.bytes,
      contentType: file.contentType,
      filename: storableFilename(file.filename),
    });
    if (!checked.success) {
      throw new PluginMessageRejected(
        `${file.filename} is empty or too large to attach.`,
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- One provider stream at a time, as above.
    const uploadId = await storeStreamedUpload({
      body: file.body,
      db: app.sql,
      file: checked.data,
      scope: {
        conversationId: threadId,
        idempotencyKey: input.idempotencyKey,
        userId: viewer.id,
      },
      storage: app.attachmentStorage,
    });
    uploadIds.push(uploadId);
  }
  const accepted = await appendThreadMessageForViewer(
    app,
    viewer,
    threadId,
    {
      idempotencyKey: input.idempotencyKey,
      message: input.message,
      uploadIds,
    },
    { attachmentStorage: app.attachmentStorage, queue },
    // Like a dashboard send, it steers the running Turn.
    "interrupt",
  );
  return { status: accepted.status };
}

/** Turn a request error into a rejection that the plugin page can show. */
async function rejectRequestErrors<T>(
  run: () => Promise<T>,
): Promise<T | { error: string; status: "rejected" }> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof PluginMessageRejected ||
      error instanceof AttachmentUploadError
    ) {
      return { error: error.message, status: "rejected" };
    }
    if (error instanceof HTTPException && error.status < 500) {
      return { error: error.message, status: "rejected" };
    }
    throw error;
  }
}

/** Close file bodies that a send did not read to the end. */
function cancelBodies(input: PluginWebMessage): void {
  for (const file of input.files) {
    // A body that `put` read is locked or done, and cancel is a no-op.
    void file.body.cancel().catch(() => undefined);
  }
}

/**
 * Let plugin routes send a dashboard Message for the signed-in person.
 *
 * The person comes from the request context that core passed to the route.
 * It runs the same checks as a dashboard send. A request error from those
 * checks comes back as `rejected`, so the plugin page can show it.
 */
export function createPluginWebMessages(
  app: PluginMessageApp,
  queue: () => ThreadWorkQueue,
): PluginWebMessages {
  return {
    check: (target) => rejectRequestErrors(() => check(app, target)),
    async send(input) {
      try {
        return await rejectRequestErrors(() => send(app, queue(), input));
      } finally {
        cancelBodies(input);
      }
    },
  };
}
