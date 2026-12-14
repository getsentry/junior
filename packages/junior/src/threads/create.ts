import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  AttachmentUploadError,
  type AttachmentUploadScope,
  verifyAttachmentUploads,
} from "@/chat/attachments/uploads";
import type { User } from "@sentry/junior-plugin-api";
import type { WebActor } from "@/chat/actor";
import {
  acceptsWebMessages,
  webActorFromUser,
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
  createThreadId,
} from "@/threads/web-input";
import { webMessageId } from "@/threads/web-message-id";
import type { AppContext } from "@/app/context-types";
import type { JuniorSqlExecutor } from "@/db/db";
import type { InboundMessageDelivery } from "@/chat/task-execution/store";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { closeInboxItemsAnsweredByReply } from "@/inbox/actions";
import { compat__webMessageSaved } from "./compat__web-message-saved";
import { markThreadRead } from "./read-position";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import { throwApiError } from "@/api/http";
import type {
  AcceptedThreadMessage,
  CreateThreadBody,
  CreateThreadMessageBody,
} from "./schema/create";
import { canAddThreadMessages, readThreadAccessFromSql } from "./access";
import { getSpaceRoot } from "@/spaces/root";
import { requireSpaceForWork } from "./space";

/** Check uploads before accepting work. A bad upload is a request error. */
async function verifyUploads(
  executor: JuniorSqlExecutor,
  scope: AttachmentUploadScope,
  uploadIds: string[] | undefined,
  storage: AttachmentStorage,
) {
  try {
    return await verifyAttachmentUploads({
      db: executor,
      scope,
      storage,
      uploadIds: uploadIds ?? [],
    });
  } catch (error) {
    if (error instanceof AttachmentUploadError) {
      throwApiError(400, error.message);
    }
    throw error;
  }
}

/**
 * Return the Conversation that a viewer's web Message goes to.
 *
 * Without an id, it is the new root that the Message idempotency key names.
 * An existing Conversation must accept web Messages from this viewer.
 */
export async function requireWebMessageThread(
  app: Pick<AppContext, "sql" | "stores">,
  viewer: User,
  threadId: string | undefined,
  idempotencyKey: string,
): Promise<string> {
  if (!threadId) {
    return createThreadId({ actorEmail: viewer.email, idempotencyKey });
  }
  const thread = await app.stores.conversations.get({
    conversationId: threadId,
  });
  if (!thread) {
    throwApiError(404, "Conversation not found.");
  }
  if (!acceptsWebMessages(thread)) {
    throwApiError(409, "Conversation does not accept web messages.");
  }

  const access = await readThreadAccessFromSql(
    app.sql.db(),
    [threadId],
    viewer,
  );
  if (!canAddThreadMessages(access.get(threadId))) {
    throwApiError(
      403,
      "Only participants can add messages. Join the conversation first.",
    );
  }
  return threadId;
}

function actorFromViewer(viewer: User): WebActor {
  const normalized = viewer.email.trim().toLowerCase();
  return webActorFromUser(viewer, {
    userName: normalized.split("@")[0] || normalized,
  });
}

/** Services that accept web input into the conversation work queue. */
interface WebInputServices {
  attachmentStorage: AttachmentStorage;
  queue: ThreadWorkQueue;
}

/** Create a dashboard root conversation and enqueue its first message. */
export async function createThreadForViewer(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  viewer: User,
  body: CreateThreadBody,
  services: WebInputServices,
): Promise<AcceptedThreadMessage> {
  // A Conversation in a Space has the Space's visibility.
  const space = body.spaceId
    ? await requireSpaceForWork(app, viewer, body.spaceId)
    : undefined;
  if (space && body.visibility && body.visibility !== space.visibility) {
    throwApiError(400, `A conversation in this Space is ${space.visibility}.`);
  }
  const visibility = space?.visibility ?? body.visibility;
  // Work in a Space starts as a child of its root.
  const spaceRoot = space ? await getSpaceRoot(app, space.id) : undefined;
  const uploads = await verifyUploads(
    app.sql,
    {
      conversationId: await requireWebMessageThread(
        app,
        viewer,
        undefined,
        body.idempotencyKey,
      ),
      idempotencyKey: body.idempotencyKey,
      userId: viewer.id,
    },
    body.uploadIds,
    services.attachmentStorage,
  );
  let accepted: AcceptedThreadMessage;
  try {
    accepted = await createAndEnqueueThread(
      app,
      {
        actor: actorFromViewer(viewer),
        idempotencyKey: body.idempotencyKey,
        message: body.message,
        artifactComments: body.artifactComments,
        uploads,
        ...(body.title ? { title: body.title } : undefined),
        ...(visibility ? { visibility } : undefined),
        ...(spaceRoot
          ? { spaceRootConversationId: spaceRoot.conversationId }
          : undefined),
      },
      {
        conversationStore: app.stores.conversations,
        attachmentStorage: services.attachmentStorage,
        queue: services.queue,
      },
    );
  } catch (error) {
    throwApiError(500, "Unable to create conversation.", error);
  }
  return accepted;
}

/** Append one viewer message to an existing conversation. */
export async function appendThreadMessageForViewer(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  viewer: User,
  threadId: string,
  body: CreateThreadMessageBody,
  services: WebInputServices,
  delivery: InboundMessageDelivery,
): Promise<AcceptedThreadMessage> {
  await requireWebMessageThread(app, viewer, threadId, body.idempotencyKey);
  const uploads = await verifyUploads(
    app.sql,
    {
      conversationId: threadId,
      idempotencyKey: body.idempotencyKey,
      userId: viewer.id,
    },
    body.uploadIds,
    services.attachmentStorage,
  );
  const actor = actorFromViewer(viewer);
  const append = () =>
    appendAndEnqueueWebMessage(
      app,
      {
        actor,
        conversationId: threadId,
        delivery,
        idempotencyKey: body.idempotencyKey,
        message: body.message,
        artifactComments: body.artifactComments,
        uploads,
      },
      {
        conversationStore: app.stores.conversations,
        attachmentStorage: services.attachmentStorage,
        queue: services.queue,
      },
    );
  // A dashboard message answers the open questions that the agent asked in
  // this Conversation, like a typed Slack reply. The viewer also saw the
  // transcript so far. The message can wait as pending with no event, so
  // move the read position here: it closes the reply notice, and a reply
  // task that runs later sees the read and adds no notice.
  const applyAccepted = async () => {
    await closeInboxItemsAnsweredByReply(app, {
      conversationId: threadId,
      delivery: {
        queue: services.queue,
        show: createInboxItemShow(app, () => app.slackAdapter()),
      },
      resolveUser: async () => viewer,
      text: body.message,
    });
    await markThreadRead(app.sql.db(), viewer, threadId, {
      lastReadSeq: Number.MAX_SAFE_INTEGER,
    });
  };
  try {
    let accepted: AcceptedThreadMessage;
    try {
      accepted = await append();
    } catch (error) {
      // A failed queue send can follow a saved append. The message still
      // answers then.
      const messageId = await webMessageId({
        threadId,
        idempotencyKey: body.idempotencyKey,
      });
      if (
        await compat__webMessageSaved(app, {
          conversationId: threadId,
          messageId,
        })
      ) {
        await applyAccepted();
      }
      throw error;
    }
    await applyAccepted();
    return accepted;
  } catch (error) {
    throwApiError(500, "Unable to append message.", error);
  }
}
