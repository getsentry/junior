import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { contentVersion, contentVersionHeaders } from "@/api/content-version";
import { jsonResponse, throwApiError } from "@/api/http";
import { CONTENT_VERSION_HEADER } from "@/api/schema/response";
import type { WaitUntilFn } from "@/handlers/types";
import type { JuniorApiEnv } from "@/api/route";
import {
  conversationAttachmentParamsSchema,
  conversationAttachmentQuerySchema,
  conversationDetailQuerySchema,
  CONVERSATION_DETAIL_VERSION_HEADER,
  CONVERSATION_VERSION_HEADER,
  conversationDetailReportSchema,
  conversationEventPageSchema,
  conversationEventsQuerySchema,
  conversationParamsSchema,
} from "./schema/conversation";
import { attachmentUploadParamsSchema } from "./schema/attachment-upload";
import {
  conversationFeedQuerySchema,
  conversationFeedSchema,
} from "./schema/feed";
import {
  conversationDetailWithMailboxReportSchema,
  conversationUnchangedDetailWithMailboxSchema,
} from "./schema/pending-messages";
import { conversationStatsReportSchema } from "./schema/stats";
import { validateRequest } from "@/api/validation";
import { requireViewer } from "@/api/viewer";
import { createConversationAccessReader } from "./access";
import { conversationAttachmentResponse } from "./attachments";
import { writeAttachmentUploadForViewer } from "./attachment-uploads";
import { readConversationDetail } from "./detail";
import { readConversationDetailEtag } from "./detail-etag";
import { readConversationEvents } from "./event-list";
import { serializeConversationFeed } from "./feed-response";
import { readConversationFeed } from "./list";
import { requireConversationPendingMessages } from "./pending-messages";
import { readConversationStats } from "./stats";
import type { OperationServices } from "@/api/operation";

/** Where the API mounts these routes. */
export const CONVERSATIONS_API_PATH = "/api/conversations";

/** Where the API mounts the upload route. */
export const ATTACHMENT_UPLOADS_API_PATH = "/api/attachment-uploads";

/** Create the HTTP routes owned by the conversations API. */
export function createConversationRoutes(
  options: OperationServices & { waitUntil: WaitUntilFn },
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.get(
    "/",
    validateRequest(
      "query",
      conversationFeedQuerySchema,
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
      // The feed does not mark waiting rows, so the read reports their count.
      let waitingRows = 0;
      const feed = await readConversationFeed(options.app, {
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
      // The token hashes the page itself, so it holds everything that the
      // query and the viewer change on it. Comparing it here, not in
      // `revalidateContent`, skips the response parse and serialization.
      const version = contentVersion(feed);
      const headers = contentVersionHeaders(version);
      if (context.req.header(CONTENT_VERSION_HEADER) === version) {
        return new Response(null, { status: 304, headers });
      }
      return jsonResponse(conversationFeedSchema, feed, { headers }, (parsed) =>
        serializeConversationFeed(parsed, waitingRows),
      );
    },
  );

  app.get("/stats", async () =>
    jsonResponse(
      conversationStatsReportSchema,
      await readConversationStats({
        app: options.app,
        waitUntil: options.waitUntil,
      }),
    ),
  );

  app.get(
    "/:conversationId/events",
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "query",
      conversationEventsQuerySchema,
      "Invalid query parameters.",
    ),
    async (context) => {
      const { conversationId } = context.req.valid("param");
      const { limit, ...boundary } = context.req.valid("query");
      const viewer = context.get("viewer");
      const report = await readConversationEvents(
        options.app,
        conversationId,
        boundary,
        {
          limit,
          ...(viewer ? { viewer } : undefined),
        },
      );
      if (!report) throwApiError(404, "Conversation not found.");
      return jsonResponse(conversationEventPageSchema, report);
    },
  );

  app.get(
    "/:conversationId/attachments/:attachmentId",
    validateRequest(
      "param",
      conversationAttachmentParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "query",
      conversationAttachmentQuerySchema,
      "Invalid query parameters.",
    ),
    async (context) => {
      const { attachmentId, conversationId } = context.req.valid("param");
      const { download } = context.req.valid("query");
      const viewer = context.get("viewer");
      return await conversationAttachmentResponse(options.app, {
        attachmentId,
        conversationId,
        download: download === true,
        // Hono answers HEAD with the GET route and drops the body.
        headOnly: context.req.method === "HEAD",
        range: context.req.header("range"),
        storage: options.attachmentStorage,
        ...(viewer ? { viewer } : undefined),
      });
    },
  );

  app.get(
    "/:conversationId",
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "query",
      conversationDetailQuerySchema,
      "Invalid query parameters.",
    ),
    async (context) => {
      const { conversationId } = context.req.valid("param");
      const { mailbox: withMailbox, ...query } = context.req.valid("query");
      const viewer = context.get("viewer");
      const viewerOptions = viewer ? { viewer } : undefined;
      const sentVersion = context.req.header(
        CONVERSATION_DETAIL_VERSION_HEADER,
      );
      // The mailbox and the detail state share one access read.
      const readAccess = createConversationAccessReader(
        options.app.sql.db(),
        viewer,
      );
      const readMailbox = () =>
        requireConversationPendingMessages(options.app, conversationId, {
          readAccess,
          ...viewerOptions,
        });
      const readVersion = () =>
        readConversationDetailEtag(options.app.sql.db(), conversationId, {
          limit: query.limit,
          readAccess,
          ...viewerOptions,
        });
      // Read the mailbox before history, as two separate reads would, so
      // input that moves from the mailbox to history is in at least one.
      // Polls send the last token: compare it before the report is built,
      // because building the report is the expensive part. A poll that may
      // answer with the mailbox alone reads the token after the mailbox:
      // input that left the mailbox is then in history, which changes it.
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
            [CONVERSATION_DETAIL_VERSION_HEADER]: version.etag,
            [CONVERSATION_VERSION_HEADER]: version.version,
          }
        : undefined;
      if (version && sentVersion === version.etag) {
        return mailbox
          ? jsonResponse(
              conversationUnchangedDetailWithMailboxSchema,
              { mailbox, unchanged: true },
              { headers },
            )
          : new Response(null, { status: 304, headers });
      }
      const report = await readConversationDetail(options.app, conversationId, {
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
            conversationDetailWithMailboxReportSchema,
            { ...report, mailbox },
            init,
          )
        : jsonResponse(conversationDetailReportSchema, report, init);
    },
  );

  return app;
}

/**
 * Largest body that this route takes. It holds the whole body in memory, and
 * only storage without browser writes, such as local memory storage, uses it.
 */
const MAX_API_UPLOAD_BYTES = 250 * 1024 * 1024;

/**
 * Create the route that takes the bytes of an upload when storage cannot sign
 * a browser write. An upload belongs to no Conversation until a Message
 * attaches it, so it has its own path.
 */
export function createAttachmentUploadRoutes(
  options: Pick<OperationServices, "app" | "attachmentStorage">,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.put(
    "/:uploadId",
    requireViewer,
    bodyLimit({
      maxSize: MAX_API_UPLOAD_BYTES,
      onError: () => {
        throwApiError(
          413,
          `Files must be ${MAX_API_UPLOAD_BYTES / 1024 / 1024} MB or less.`,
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
