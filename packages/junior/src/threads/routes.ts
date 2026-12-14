import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { contentVersion, contentVersionHeaders } from "@/api/content-version";
import { jsonResponse, throwApiError } from "@/api/http";
import { CONTENT_VERSION_HEADER } from "@/api/schema/response";
import type { JuniorApiEnv } from "@/api/route";
import {
  threadAttachmentParamsSchema,
  threadAttachmentQuerySchema,
  threadDetailQuerySchema,
  THREAD_DETAIL_VERSION_HEADER,
  CONVERSATION_VERSION_HEADER,
  threadDetailReportSchema,
  threadEventPageSchema,
  threadEventsQuerySchema,
  threadParamsSchema,
} from "./schema/thread";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import { attachmentUploadParamsSchema } from "./schema/attachment-upload";
import { threadFeedQuerySchema, threadFeedSchema } from "./schema/feed";
import {
  threadDetailWithMailboxReportSchema,
  threadUnchangedDetailWithMailboxSchema,
} from "./schema/pending-messages";
import { validateRequest } from "@/api/validation";
import { requireViewer } from "@/api/viewer";
import { createThreadAccessReader } from "./access";
import { threadAttachmentResponse } from "./attachments";
import { writeAttachmentUploadForViewer } from "./attachment-uploads";
import { readThreadDetail } from "./detail";
import { readThreadDetailEtag } from "./detail-etag";
import { readThreadEvents } from "./event-list";
import { serializeThreadFeed } from "./feed-response";
import { readThreadFeed } from "./list";
import { requireThreadPendingMessages } from "./pending-messages";
import type { OperationServices } from "@/api/operation";

export const THREADS_API_PATH = "/api/threads";

export const ATTACHMENT_UPLOADS_API_PATH = "/api/attachment-uploads";

export function createThreadRoutes(
  options: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.get(
    "/",
    validateRequest(
      "query",
      threadFeedQuerySchema,
      "Invalid query parameters.",
    ),
    async (context) => {
      const {
        actorEmail,
        codeRepositoryId,
        cursor,
        include,
        q,
        spaceId,
        status,
      } = context.req.valid("query");
      const viewer = context.get("viewer");
      let waitingRows = 0;
      const feed = await readThreadFeed(options.app, {
        ...(actorEmail ? { actorEmail } : undefined),
        ...(codeRepositoryId ? { codeRepositoryId } : undefined),
        ...(cursor ? { cursor } : undefined),
        include,
        onWaitingRows: (count) => {
          waitingRows = count;
        },
        ...(q ? { q } : undefined),
        ...(spaceId ? { spaceId } : undefined),
        status,
        ...(viewer ? { viewer } : undefined),
      });
      const version = contentVersion(feed);
      const headers = contentVersionHeaders(version);
      if (context.req.header(CONTENT_VERSION_HEADER) === version) {
        return new Response(null, { status: 304, headers });
      }
      return jsonResponse(threadFeedSchema, feed, { headers }, (parsed) =>
        serializeThreadFeed(parsed, waitingRows),
      );
    },
  );

  app.get(
    "/:threadId/events",
    validateRequest("param", threadParamsSchema, "Invalid route parameters."),
    validateRequest(
      "query",
      threadEventsQuerySchema,
      "Invalid query parameters.",
    ),
    async (context) => {
      const { threadId: conversationId } = context.req.valid("param");
      const { limit, ...boundary } = context.req.valid("query");
      const viewer = context.get("viewer");
      const report = await readThreadEvents(
        options.app,
        conversationId,
        boundary,
        {
          limit,
          ...(viewer ? { viewer } : undefined),
        },
      );
      if (!report) throwApiError(404, "Conversation not found.");
      return jsonResponse(threadEventPageSchema, report);
    },
  );

  app.get(
    "/:threadId/attachments/:attachmentId",
    validateRequest(
      "param",
      threadAttachmentParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "query",
      threadAttachmentQuerySchema,
      "Invalid query parameters.",
    ),
    async (context) => {
      const { attachmentId, threadId: conversationId } =
        context.req.valid("param");
      const { download } = context.req.valid("query");
      const viewer = context.get("viewer");
      return await threadAttachmentResponse(options.app, {
        attachmentId,
        conversationId,
        download: download === true,
        headOnly: context.req.method === "HEAD",
        range: context.req.header("range"),
        storage: options.attachmentStorage,
        ...(viewer ? { viewer } : undefined),
      });
    },
  );

  app.get(
    "/:threadId",
    validateRequest("param", threadParamsSchema, "Invalid route parameters."),
    validateRequest(
      "query",
      threadDetailQuerySchema,
      "Invalid query parameters.",
    ),
    async (context) => {
      const { threadId: conversationId } = context.req.valid("param");
      const { mailbox: withMailbox, ...query } = context.req.valid("query");
      const viewer = context.get("viewer");
      const viewerOptions = viewer ? { viewer } : undefined;
      const sentVersion = context.req.header(THREAD_DETAIL_VERSION_HEADER);
      const readAccess = createThreadAccessReader(options.app.sql.db(), viewer);
      const readMailbox = () =>
        requireThreadPendingMessages(options.app, conversationId, {
          readAccess,
          ...viewerOptions,
        });
      const readVersion = () =>
        readThreadDetailEtag(options.app.sql.db(), conversationId, {
          limit: query.limit,
          readAccess,
          ...viewerOptions,
        });
      const [mailbox, version] =
        withMailbox && sentVersion
          ? [await readMailbox(), await readVersion()]
          : await Promise.all([
              withMailbox ? readMailbox() : undefined,
              readVersion(),
            ]);
      const headers = version
        ? {
            "cache-control": "private, no-store",
            [THREAD_DETAIL_VERSION_HEADER]: version.etag,
            [CONVERSATION_VERSION_HEADER]: version.version,
          }
        : undefined;
      if (version && sentVersion === version.etag) {
        return mailbox
          ? jsonResponse(
              threadUnchangedDetailWithMailboxSchema,
              { mailbox, unchanged: true },
              { headers },
            )
          : new Response(null, { status: 304, headers });
      }
      const report = await readThreadDetail(options.app, conversationId, {
        ...query,
        ...(version
          ? {
              stored: {
                record: version.record,
                state: version.state,
                subtree: version.subtree,
              },
            }
          : undefined),
        ...viewerOptions,
      });
      if (!report) throwApiError(404, "Conversation not found.");
      const init = headers ? { headers } : undefined;
      return mailbox
        ? jsonResponse(
            threadDetailWithMailboxReportSchema,
            { ...report, mailbox },
            init,
          )
        : jsonResponse(threadDetailReportSchema, report, init);
    },
  );

  return app;
}

export function createAttachmentUploadRoutes(
  options: Pick<OperationServices, "app" | "attachmentStorage">,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.put(
    "/:uploadId",
    requireViewer,
    bodyLimit({
      maxSize: MAX_ATTACHMENT_BYTES,
      onError: () => {
        throwApiError(
          413,
          `Files must be ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB or less.`,
        );
      },
    }),
    validateRequest(
      "param",
      attachmentUploadParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      await writeAttachmentUploadForViewer(options.app, {
        readBody: () => context.req.arrayBuffer(),
        storage: options.attachmentStorage,
        uploadId: context.req.valid("param").uploadId,
        viewer: context.get("viewer"),
      });
      return context.body(null, 204);
    },
  );

  return app;
}
