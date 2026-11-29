import type { AppContext } from "@/app/context-types";
import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { setSentryUser } from "@/chat/logging";
import { contentVersion, contentVersionHeaders } from "../content-version";
import { emptyResponse, jsonResponse, throwApiError } from "../http";
import { CONTENT_VERSION_HEADER } from "../schema/response";
import type { WaitUntilFn } from "@/handlers/types";
import type { JuniorApiEnv } from "../route";
import {
  forkConversationBodySchema,
  forkConversationResponseSchema,
} from "../schema/conversation-fork";
import {
  acceptedConversationMessageSchema,
  createConversationBodySchema,
  createConversationMessageBodySchema,
} from "../schema/conversation-create";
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
} from "../schema/conversation";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import {
  attachmentUploadParamsSchema,
  attachmentUploadSchema,
  createAttachmentUploadBodySchema,
} from "../schema/conversation-attachment-upload";
import {
  conversationFeedQuerySchema,
  conversationFeedSchema,
} from "../schema/conversation-feed";
import {
  conversationCatchUpBodySchema,
  conversationCatchUpSchema,
} from "../schema/conversation-catch-up";
import {
  reorderPinnedConversationsBodySchema,
  reorderPinnedConversationsResponseSchema,
} from "../schema/conversation-pin";
import {
  conversationDeliveryBodySchema,
  conversationDeliveryResponseSchema,
} from "../schema/conversation-delivery";
import {
  conversationInviteBodySchema,
  conversationInviteResponseSchema,
} from "../schema/conversation-subscription";
import {
  steerConversationPendingMessagesBodySchema,
  steerConversationPendingMessagesResponseSchema,
  conversationDetailWithMailboxReportSchema,
  conversationPendingMessagesReportSchema,
  conversationUnchangedDetailWithMailboxSchema,
} from "../schema/conversation-pending-messages";
import { conversationReadPositionSchema } from "../schema/conversation-read-position";
import { conversationOutlineSchema } from "../schema/conversation-outline";
import { conversationStatsReportSchema } from "../schema/conversation-stats";
import {
  continueConversationInSlackBodySchema,
  continueConversationInSlackResponseSchema,
} from "../schema/conversation-continue-in-slack";
import { conversationChildAgentsReportSchema } from "../schema/child-agent";
import {
  conversationWatchesReportSchema,
  watchParamsSchema,
} from "../schema/watch";
import {
  conversationTodoSchema,
  conversationTodosReportSchema,
  todoParamsSchema,
  todoStatusBodySchema,
} from "../schema/todos";
import {
  conversationQuestionsQuerySchema,
  conversationQuestionsReportSchema,
} from "../schema/conversation-questions";
import { apiOperationHandler } from "../operation";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";
import { createConversationAccessReader } from "./access";
import { reportConversationRead } from "./read-position";
import { catchUpOnConversation } from "./catch-up";
import { reorderPinnedConversations } from "./pin";
import { inviteToConversation } from "./subscription";
import { setConversationDeliveryForViewer } from "./delivery";
import {
  archiveConversationOperation,
  cancelQueuedMessagesOperation,
  leaveConversationOperation,
  archiveDoneConversationsOperation,
  pinConversationOperation,
  renameConversationOperation,
  setConversationSpaceOperation,
  setConversationAutoArchiveOperation,
  setConversationSubscriptionOperation,
  stopConversationOperation,
} from "./operations";
import { requireConversationChildAgents } from "./child-agents";
import { continueConversationInSlackForViewer } from "./continue-in-slack";
import { conversationAttachmentResponse } from "./attachments";
import {
  createAttachmentUploadForViewer,
  writeAttachmentUploadForViewer,
} from "./attachment-uploads";
import {
  appendConversationMessageForViewer,
  createConversationForViewer,
  type WebInputServices,
} from "./create";
import { readConversationDetail } from "./detail";
import { readConversationDetailEtag } from "./detail-etag";
import { forkConversationForViewer, keepQuickQuestionForViewer } from "./fork";
import { readConversationEvents } from "./event-list";
import { serializeConversationFeed } from "./feed-response";
import { readConversationFeed } from "./list";
import { readConversationOutline } from "./outline";
import { steerConversationPendingMessagesForViewer } from "./steer-pending-messages";
import { requireConversationPendingMessages } from "./pending-messages";
import { readConversationStats } from "./stats";
import {
  cancelConversationWatchForViewer,
  requireConversationWatches,
} from "./watches";
import { requireConversationTodos, setConversationTodoStatus } from "./todos";
import { requireConversationQuestions } from "./questions";

/** Create the HTTP routes owned by the conversations API. */
export function createConversationRoutes(
  options: WebInputServices & { app: AppContext; waitUntil: WaitUntilFn },
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  // Files go to attachment storage first, so a Message body holds only text
  // and upload ids.
  const messageBodyLimit = bodyLimit({ maxSize: 262_144 });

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

  app.post(
    "/",
    requireViewer,
    messageBodyLimit,
    validateRequest(
      "json",
      createConversationBodySchema,
      "Invalid request body.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const body = context.req.valid("json");
      return jsonResponse(
        acceptedConversationMessageSchema,
        await createConversationForViewer(options.app, viewer, body, options),
      );
    },
  );

  app.post(
    "/attachment-uploads",
    requireViewer,
    bodyLimit({ maxSize: 8_192 }),
    validateRequest(
      "json",
      createAttachmentUploadBodySchema,
      "Invalid request body.",
    ),
    async (context) =>
      jsonResponse(
        attachmentUploadSchema,
        await createAttachmentUploadForViewer(
          options.app,
          context.get("viewer"),
          context.req.valid("json"),
          options.attachmentStorage,
        ),
      ),
  );

  app.put(
    "/attachment-uploads/:uploadId",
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

  app.post(
    "/:conversationId/messages",
    requireViewer,
    messageBodyLimit,
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "json",
      createConversationMessageBodySchema,
      "Invalid request body.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const { conversationId } = context.req.valid("param");
      const body = context.req.valid("json");
      return jsonResponse(
        acceptedConversationMessageSchema,
        // A dashboard message steers the running Turn, like a Slack mention.
        await appendConversationMessageForViewer(
          options.app,
          viewer,
          conversationId,
          body,
          options,
          "interrupt",
        ),
      );
    },
  );

  app.post(
    "/:conversationId/stop",
    requireViewer,
    apiOperationHandler(stopConversationOperation, options),
  );

  app.post(
    "/:conversationId/continue-in-slack",
    requireViewer,
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "json",
      continueConversationInSlackBodySchema,
      "Invalid request body.",
    ),
    async (context) =>
      jsonResponse(
        continueConversationInSlackResponseSchema,
        await continueConversationInSlackForViewer(
          options.app,
          context.get("viewer"),
          context.req.valid("param").conversationId,
          context.req.valid("json"),
        ),
      ),
  );

  app.post(
    "/:conversationId/forks",
    requireViewer,
    // A Quick question quote is up to 4,000 characters.
    bodyLimit({ maxSize: 32_768 }),
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "json",
      forkConversationBodySchema,
      "Invalid request body.",
    ),
    async (context) =>
      jsonResponse(
        forkConversationResponseSchema,
        await forkConversationForViewer(
          options.app,
          context.get("viewer"),
          context.req.valid("param").conversationId,
          context.req.valid("json"),
        ),
      ),
  );

  app.post(
    "/:conversationId/quick-question/keep",
    requireViewer,
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) =>
      jsonResponse(
        forkConversationResponseSchema,
        await keepQuickQuestionForViewer(
          options.app,
          context.get("viewer"),
          context.req.valid("param").conversationId,
        ),
      ),
  );

  app.patch(
    "/:conversationId/archive",
    requireViewer,
    apiOperationHandler(archiveConversationOperation, options),
  );

  app.put(
    "/:conversationId/space",
    requireViewer,
    apiOperationHandler(setConversationSpaceOperation, options),
  );

  app.patch(
    "/:conversationId/pin",
    requireViewer,
    apiOperationHandler(pinConversationOperation, options),
  );

  app.patch(
    "/:conversationId/delivery",
    requireViewer,
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "json",
      conversationDeliveryBodySchema,
      "Invalid request body.",
    ),
    async (context) =>
      jsonResponse(
        conversationDeliveryResponseSchema,
        await setConversationDeliveryForViewer(
          options.app,
          context.get("viewer"),
          context.req.valid("param").conversationId,
          context.req.valid("json"),
        ),
      ),
  );

  app.post(
    "/:conversationId/leave",
    requireViewer,
    apiOperationHandler(leaveConversationOperation, options),
  );

  app.patch(
    "/:conversationId/subscription",
    requireViewer,
    apiOperationHandler(setConversationSubscriptionOperation, options),
  );

  app.post(
    "/:conversationId/invites",
    requireViewer,
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "json",
      conversationInviteBodySchema,
      "Invalid request body.",
    ),
    async (context) =>
      jsonResponse(
        conversationInviteResponseSchema,
        await inviteToConversation(
          options.app,
          context.get("viewer"),
          context.req.valid("param").conversationId,
          context.req.valid("json"),
        ),
      ),
  );

  app.patch(
    "/:conversationId/title",
    requireViewer,
    apiOperationHandler(renameConversationOperation, options),
  );

  app.put(
    "/:conversationId/read-position",
    requireViewer,
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "json",
      conversationReadPositionSchema,
      "Invalid request body.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const { conversationId } = context.req.valid("param");
      const body = context.req.valid("json");
      return jsonResponse(
        conversationReadPositionSchema,
        await reportConversationRead(options.app, viewer, conversationId, body),
      );
    },
  );

  app.put(
    "/pin-order",
    requireViewer,
    validateRequest(
      "json",
      reorderPinnedConversationsBodySchema,
      "Invalid request body.",
    ),
    async (context) =>
      jsonResponse(
        reorderPinnedConversationsResponseSchema,
        await reorderPinnedConversations(
          options.app,
          context.get("viewer"),
          context.req.valid("json"),
        ),
      ),
  );

  app.post(
    "/archive-done",
    requireViewer,
    apiOperationHandler(archiveDoneConversationsOperation, options),
  );

  app.patch(
    "/:conversationId/auto-archive",
    requireViewer,
    apiOperationHandler(setConversationAutoArchiveOperation, options),
  );

  app.post(
    "/:conversationId/catch-up",
    requireViewer,
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "json",
      conversationCatchUpBodySchema,
      "Invalid request body.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      // Count catch-up readers in Sentry.
      setSentryUser({ id: viewer.id });
      const { conversationId } = context.req.valid("param");
      const body = context.req.valid("json");
      return jsonResponse(
        conversationCatchUpSchema,
        await catchUpOnConversation(
          options.app,
          viewer,
          conversationId,
          body,
          options.app.config.bot.fastModelId,
        ),
      );
    },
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
    "/:conversationId/outline",
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      const { conversationId } = context.req.valid("param");
      const viewer = context.get("viewer");
      const outline = await readConversationOutline(
        options.app,
        conversationId,
        viewer ? { viewer } : undefined,
      );
      if (!outline) throwApiError(404, "Conversation not found.");
      return jsonResponse(conversationOutlineSchema, outline);
    },
  );

  app.get(
    "/:conversationId/agents",
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      const { conversationId } = context.req.valid("param");
      const viewer = context.get("viewer");
      return jsonResponse(
        conversationChildAgentsReportSchema,
        await requireConversationChildAgents(options.app, conversationId, {
          viewer,
        }),
      );
    },
  );

  app.get(
    "/:conversationId/watches",
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      const { conversationId } = context.req.valid("param");
      const viewer = context.get("viewer");
      return jsonResponse(
        conversationWatchesReportSchema,
        await requireConversationWatches(options.app, conversationId, {
          viewer,
        }),
      );
    },
  );

  app.delete(
    "/:conversationId/watches/:watchId",
    requireViewer,
    validateRequest("param", watchParamsSchema, "Invalid route parameters."),
    async (context) => {
      const { conversationId, watchId } = context.req.valid("param");
      await cancelConversationWatchForViewer(
        options.app,
        context.get("viewer"),
        conversationId,
        watchId,
      );
      return emptyResponse();
    },
  );

  app.get(
    "/:conversationId/todos",
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      const { conversationId } = context.req.valid("param");
      const viewer = context.get("viewer");
      return jsonResponse(
        conversationTodosReportSchema,
        await requireConversationTodos(options.app, conversationId, { viewer }),
      );
    },
  );

  app.get(
    "/:conversationId/questions",
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "query",
      conversationQuestionsQuerySchema,
      "Invalid query parameters.",
    ),
    async (context) => {
      const { conversationId } = context.req.valid("param");
      const { ids } = context.req.valid("query");
      return jsonResponse(
        conversationQuestionsReportSchema,
        await requireConversationQuestions(
          options.app.sql,
          conversationId,
          ids,
          context.get("viewer"),
        ),
      );
    },
  );

  app.patch(
    "/:conversationId/todos/:todoId",
    requireViewer,
    validateRequest("param", todoParamsSchema, "Invalid route parameters."),
    validateRequest("json", todoStatusBodySchema, "Invalid request body."),
    async (context) => {
      const { conversationId, todoId } = context.req.valid("param");
      return jsonResponse(
        conversationTodoSchema,
        await setConversationTodoStatus(
          options.app,
          context.get("viewer"),
          conversationId,
          todoId,
          context.req.valid("json"),
        ),
      );
    },
  );

  app.get(
    "/:conversationId/pending-messages",
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      const { conversationId } = context.req.valid("param");
      const viewer = context.get("viewer");
      return jsonResponse(
        conversationPendingMessagesReportSchema,
        await requireConversationPendingMessages(options.app, conversationId, {
          viewer,
        }),
      );
    },
  );

  app.post(
    "/:conversationId/pending-messages/steer",
    requireViewer,
    validateRequest(
      "param",
      conversationParamsSchema,
      "Invalid route parameters.",
    ),
    validateRequest(
      "json",
      steerConversationPendingMessagesBodySchema,
      "Invalid request body.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const { conversationId } = context.req.valid("param");
      const body = context.req.valid("json");
      return jsonResponse(
        steerConversationPendingMessagesResponseSchema,
        await steerConversationPendingMessagesForViewer(
          options.app,
          viewer,
          conversationId,
          body,
        ),
      );
    },
  );

  app.delete(
    "/:conversationId/pending-messages",
    requireViewer,
    apiOperationHandler(cancelQueuedMessagesOperation, options),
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
