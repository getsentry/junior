import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  AttachmentUploadError,
  type AttachmentUploadScope,
  verifyAttachmentUploads,
} from "@/chat/attachments/uploads";
import type { User } from "@sentry/junior-plugin-api";
import { webActorFromUser, type WebActor } from "@/chat/actor";
import {
  acceptsWebMessages,
  appendAndEnqueueWebMessage,
  createAndEnqueueThread,
  createThreadId,
} from "@/threads/actions/web-input";
import { webMessageId } from "@/threads/web-message-id";
import type { JuniorSqlExecutor } from "@/db/db";
import type { InboundMessageDelivery } from "@/turn-steps/inbound-message";
import { hasInput } from "@/core/turn/inbox";
import { markThreadRead } from "@/threads/actions/read";
import { mapBounded } from "@/fan-out";
import { throwApiError } from "@/operations/http";
import type {
  AcceptedThreadMessage,
  CreateThreadBody,
  CreateThreadMessageBody,
} from "@/threads/schema/create";
import {
  canAddThreadMessages,
  readThreadAccessFromSql,
} from "@/threads/access";
import { getSpaceRoot } from "@/threads/sql/spaces";
import { requireSpaceForWork } from "@/threads/space";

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

export async function requireWebMessageThread(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  viewer: User,
  threadId: string | undefined,
  idempotencyKey: string,
): Promise<string> {
  if (!threadId) {
    return createThreadId({ actorEmail: viewer.email, idempotencyKey });
  }
  const thread = await app.stores.threads.get({
    threadId,
  });
  if (!thread) {
    throwApiError(404, "Thread not found.");
  }
  if (!acceptsWebMessages(thread)) {
    throwApiError(409, "Thread does not accept web messages.");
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

interface WebInputServices {
  attachmentStorage: AttachmentStorage;
}

export async function createThreadForViewer(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  viewer: User,
  body: CreateThreadBody,
  services: WebInputServices,
): Promise<AcceptedThreadMessage> {
  const space = body.spaceId
    ? await requireSpaceForWork(app, viewer, body.spaceId)
    : undefined;
  if (space && body.visibility && body.visibility !== space.visibility) {
    throwApiError(400, `A conversation in this Space is ${space.visibility}.`);
  }
  const visibility = space?.visibility ?? body.visibility;
  const spaceRoot = space ? await getSpaceRoot(app, space.id) : undefined;
  const uploads = await verifyUploads(
    app.sql,
    {
      threadId: await requireWebMessageThread(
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
        ...(spaceRoot ? { spaceRootThreadId: spaceRoot.threadId } : undefined),
      },
      {
        threadStore: app.stores.threads,
        attachmentStorage: services.attachmentStorage,
      },
    );
  } catch (error) {
    throwApiError(500, "Unable to create conversation.", error);
  }
  return accepted;
}

export async function appendThreadMessageForViewer(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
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
      threadId,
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
        threadId,
        delivery,
        idempotencyKey: body.idempotencyKey,
        message: body.message,
        artifactComments: body.artifactComments,
        uploads,
      },
      {
        threadStore: app.stores.threads,
        attachmentStorage: services.attachmentStorage,
      },
    );
  const applyAccepted = async () => {
    await mapBounded(app.coreRegistrations, async ({ coreHooks }) => {
      await coreHooks?.personReplied?.({
        person: viewer,
        text: body.message,
        threadId,
      });
    });
    await markThreadRead(app, viewer, threadId, {
      lastReadSeq: Number.MAX_SAFE_INTEGER,
    });
  };
  try {
    let accepted: AcceptedThreadMessage;
    try {
      accepted = await append();
    } catch (error) {
      const messageId = await webMessageId({
        threadId,
        idempotencyKey: body.idempotencyKey,
      });
      if (
        await hasInput(
          { executor: app.sql },
          { threadId, idempotencyKey: messageId },
        )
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
