import { mockAutomationCollection } from "./automation-collection";
import { Hono } from "hono";
import { jsonResponse, type JuniorApiVariables } from "@sentry/junior/api";
import type { User } from "@sentry/junior-plugin-api";
import {
  acceptedConversationMessageSchema,
  attachmentUploadSchema,
  createAttachmentUploadBodySchema,
  createConversationBodySchema,
  createConversationMessageBodySchema,
  startQuickQuestionBodySchema,
  startQuickQuestionResponseSchema,
  webMessageId,
  archiveConversationsBodySchema,
  archiveConversationsResponseSchema,
  pinConversationBodySchema,
  pinConversationResponseSchema,
  reorderPinnedConversationsBodySchema,
  reorderPinnedConversationsResponseSchema,
  conversationAutoArchiveSchema,
  conversationJoinResponseSchema,
  conversationChildAgentsReportSchema,
  conversationDetailQuerySchema,
  conversationDetailReportSchema,
  conversationDetailWithMailboxReportSchema,
  conversationEventPageSchema,
  conversationEventsQuerySchema,
  conversationFeedQuerySchema,
  conversationFeedSchema,
  conversationParamsSchema,
  continueConversationInSlackBodySchema,
  continueConversationInSlackResponseSchema,
  conversationReadPositionSchema,
  conversationOutlineSchema,
  conversationPendingMessagesReportSchema,
  conversationStatsReportSchema,
  conversationQuestionsQuerySchema,
  conversationQuestionsReportSchema,
  conversationTodosReportSchema,
  codeOverviewReportSchema,
  codeRepositoryParamsSchema,
  codeRepositoryQuerySchema,
  codeRepositoryReportSchema,
  locationDetailReportSchema,
  locationDirectoryReportSchema,
  locationParamsSchema,
  cacheHealthQuerySchema,
  cacheHealthReportSchema,
  cacheWarmingSavingsReportSchema,
  pluginOperationalReportFeedSchema,
  objectLinksQuerySchema,
  objectLinksReportSchema,
  versionsSchema,
  automationExecutionListSchema,
  automationListSchema,
  automationParamsSchema,
  automationSummarySchema,
  automationRunListSchema,
  conversationCatchUpBodySchema,
  conversationCatchUpSchema,
  DEFAULT_NOTIFICATION_SCHEDULE,
  notificationScheduleSchema,
  notificationSettingsSchema,
  type NotificationSchedule,
  updateConversationBodySchema,
  updateConversationResponseSchema,
  type UpdateConversationResponse,
  type ArtifactComments,
} from "@sentry/junior/api/schema";
import { mockChartPng } from "./chart-png";
import { errorResponse } from "./errors";
import { mountMockPeopleRoutes } from "./people-routes";
import { registerMockCodeChangeSearchRoutes } from "./code-change-search";
import { registerMockSearchRoutes } from "./search-routes";
import { mockDemoMp4 } from "./demo-mp4";
import {
  readMockChildAgentsReport,
  readMockConversationDetailReport,
  readMockConversationFeedPage,
} from "./conversation-reports";
import { MOCK_AVATAR_SVG, readMockObjectLinks } from "./objects";
import { readMockConversationOutline } from "./outline";
import {
  answerMockInboxItemByReply,
  readMockConversationQuestions,
} from "./inbox-items";
import { markMockConversationRead } from "./read-positions";
import { readMockCodeRepository } from "./code-repository";
import {
  NOW_MS,
  continueMockConversationInSlack,
  readMockConversationDetail,
  readMockConversationEvents,
  readMockConversationEventsAround,
  readMockConversationPendingMessages,
  readMockConversationStats,
  readMockCodeOverview,
  readMockLocationDetail,
  readMockLocationDirectory,
  readMockPluginReports,
  readMockAutomationExecutions,
  readMockAutomationList,
  setMockConversationArchived,
  setMockConversationPinned,
  setMockConversationDeliveryPaused,
  setMockConversationJoined,
  setMockPinOrder,
  setMockConversationTitle,
  setMockConversationAutoArchive,
  archiveMockDoneConversations,
} from "./fixtures";
import {
  createMockConversation,
  forkMockConversation,
  recordMockSend,
} from "./sends";
import {
  readMockCacheHealth,
  readMockCacheWarmingSavings,
} from "./cache-warming";
import { addMockInboxItemRoutes } from "./inbox-item-routes";
import { readMockConversationTodos } from "./todos";
import {
  addMockConversationSpaceRoutes,
  createMockLeads,
  createMockSpaceRoutes,
  mockSpaceForWork,
  startMockConversationInSpace,
  withMockSpace,
  moveMockConversationToSpace,
} from "./spaces";

function viewerIdentity(viewer: User) {
  return { email: viewer.email, fullName: viewer.displayName ?? viewer.email };
}

/** Add one web message to a mock Conversation and answer like the API. */
async function acceptMockSend(
  conversationId: string,
  body: {
    artifactComments?: ArtifactComments | undefined;
    idempotencyKey: string;
    message: string;
  },
  viewer: User,
): Promise<Response> {
  const messageId = await webMessageId({
    conversationId,
    idempotencyKey: body.idempotencyKey,
  });
  const status = recordMockSend(conversationId, {
    actorIdentity: viewerIdentity(viewer),
    artifactComments: body.artifactComments,
    messageId,
    text: body.message,
  });
  return jsonResponse(acceptedConversationMessageSchema, {
    conversationId,
    messageId,
    status,
  });
}

/** The notification settings that the mock API answers for a schedule. */
export function readMockNotificationSettings(
  schedule: NotificationSchedule = DEFAULT_NOTIFICATION_SCHEDULE,
) {
  return {
    deviceCount: 0,
    schedule,
    timezone: schedule.timezone ?? "America/Los_Angeles",
    timezoneSource: schedule.timezone
      ? ("manual" as const)
      : ("slack" as const),
  };
}

function mockNotificationSettings(schedule: NotificationSchedule) {
  return jsonResponse(
    notificationSettingsSchema,
    readMockNotificationSettings(schedule),
  );
}

/** Create the reporting API used exclusively by local dashboard mocks. */
export function createMockReportingApi(): Hono<{
  Variables: JuniorApiVariables;
}> {
  const app = new Hono<{ Variables: JuniorApiVariables }>();

  // Mocks have no Web Push keys, so only notification hours can change.
  app.get("/notifications", () =>
    mockNotificationSettings(DEFAULT_NOTIFICATION_SCHEDULE),
  );
  app.put("/notifications/schedule", async (c) => {
    const parsed = notificationScheduleSchema.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!parsed.success) return errorResponse("Invalid schedule.", 400);
    return mockNotificationSettings(parsed.data);
  });

  app.get("/code", () =>
    jsonResponse(codeOverviewReportSchema, readMockCodeOverview()),
  );
  registerMockCodeChangeSearchRoutes(app);
  app.get("/code/repositories/:repositoryId", (c) => {
    const params = codeRepositoryParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const query = codeRepositoryQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return errorResponse("Invalid query parameters.", 400);
    }
    const report = readMockCodeRepository(
      params.data.repositoryId,
      query.data.state,
    );
    return report
      ? jsonResponse(codeRepositoryReportSchema, report)
      : errorResponse("Repository not found.", 404);
  });
  app.get("/plugin-reports", () =>
    jsonResponse(pluginOperationalReportFeedSchema, readMockPluginReports()),
  );

  app.get("/objects", (c) => {
    const query = objectLinksQuerySchema.safeParse({
      url: c.req.queries("url"),
    });
    if (!query.success) return errorResponse("Invalid object links.", 400);
    return jsonResponse(
      objectLinksReportSchema,
      readMockObjectLinks(query.data.url),
    );
  });
  // Every mock image is the same chart.
  app.get(
    "/images/:id",
    () =>
      new Response(mockChartPng, {
        headers: {
          "cache-control": "private, max-age=86400",
          "content-type": "image/png",
        },
      }),
  );
  app.get(
    "/people/avatars/:id",
    () =>
      new Response(MOCK_AVATAR_SVG, {
        headers: {
          "cache-control": "private, max-age=86400",
          "content-type": "image/svg+xml",
        },
      }),
  );
  mountMockPeopleRoutes(app);
  app.get("/cache-warming/health", (c) => {
    const query = cacheHealthQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return errorResponse("Invalid query parameters.", 400);
    }
    return jsonResponse(
      cacheHealthReportSchema,
      readMockCacheHealth(query.data.window),
    );
  });
  app.get("/cache-warming/savings", (c) => {
    const days = Number(c.req.query("days") ?? 30);
    if (![1, 7, 30, 90].includes(days)) {
      return errorResponse("Invalid query parameters.", 400);
    }
    return jsonResponse(
      cacheWarmingSavingsReportSchema,
      readMockCacheWarmingSavings(days),
    );
  });
  app.get("/locations", () =>
    jsonResponse(locationDirectoryReportSchema, readMockLocationDirectory()),
  );
  app.get("/locations/:locationId", (c) => {
    const params = locationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const { locationId } = params.data;
    const report = readMockLocationDetail(locationId);
    return report
      ? jsonResponse(locationDetailReportSchema, report)
      : errorResponse("Location not found.", 404);
  });
  app.route("/spaces", createMockSpaceRoutes());
  addMockConversationSpaceRoutes(app);
  app.get("/conversations", (c) => {
    const query = conversationFeedQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return errorResponse("Invalid query parameters.", 400);
    }
    // A search finds Spaces by their Leads, which may not exist yet.
    const viewer = c.get("viewer");
    if (query.data.q && viewer) createMockLeads(viewer);
    const page = readMockConversationFeedPage(
      query.data,
      new URL(c.req.url).origin,
    );
    return page
      ? jsonResponse(conversationFeedSchema, page)
      : errorResponse("Invalid conversation feed cursor.", 400);
  });
  // Uploads take the bytes and drop them. A mock send shows only the text.
  app.post("/attachment-uploads", async (c) => {
    if (!c.get("viewer"))
      return errorResponse("Sign in to send messages.", 401);
    const body = createAttachmentUploadBodySchema.safeParse(await c.req.json());
    if (!body.success) return errorResponse("Invalid request body.", 400);
    const uploadId = crypto.randomUUID();
    return jsonResponse(attachmentUploadSchema, {
      uploadId,
      target: {
        headers: { "content-type": body.data.contentType },
        method: "PUT",
        url: `/api/attachment-uploads/${uploadId}`,
      },
    });
  });
  app.put("/attachment-uploads/:uploadId", async (c) => {
    if (!c.get("viewer"))
      return errorResponse("Sign in to send messages.", 401);
    await c.req.arrayBuffer();
    return c.body(null, 204);
  });
  // Sends get a fixed reply instead of an agent run. See `./sends`.
  app.post("/conversations", async (c) => {
    const viewer = c.get("viewer");
    if (!viewer) return errorResponse("Sign in to send messages.", 401);
    const body = createConversationBodySchema.safeParse(await c.req.json());
    if (!body.success) return errorResponse("Invalid request body.", 400);
    const { spaceId, ...create } = body.data;
    const target = spaceId ? mockSpaceForWork(spaceId) : undefined;
    if (target && "error" in target)
      return errorResponse(target.error, target.status);
    const conversationId = createMockConversation({
      actorIdentity: viewerIdentity(viewer),
      ...create,
    });
    if (spaceId) startMockConversationInSpace(conversationId, spaceId);
    return acceptMockSend(conversationId, body.data, viewer);
  });
  app.post("/conversations/:conversationId/messages", async (c) => {
    const viewer = c.get("viewer");
    if (!viewer) return errorResponse("Sign in to send messages.", 401);
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) return errorResponse("Invalid route parameters.", 400);
    const body = createConversationMessageBodySchema.safeParse(
      await c.req.json(),
    );
    if (!body.success) return errorResponse("Invalid request body.", 400);
    if (!readMockConversationDetail(params.data.conversationId)) {
      return errorResponse("Conversation not found.", 404);
    }
    // A message answers an open question, like a reply that the decision
    // model matches.
    answerMockInboxItemByReply(
      NOW_MS,
      params.data.conversationId,
      body.data.message,
    );
    return acceptMockSend(params.data.conversationId, body.data, viewer);
  });
  app.post("/conversations/:conversationId/quick-questions", async (c) => {
    const viewer = c.get("viewer");
    if (!viewer) return errorResponse("Sign in to ask a Quick question.", 401);
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) return errorResponse("Invalid route parameters.", 400);
    const body = startQuickQuestionBodySchema.safeParse(await c.req.json());
    if (!body.success) return errorResponse("Invalid request body.", 400);
    const source = readMockConversationDetail(params.data.conversationId);
    const reply = source?.events.find(
      ({ data }) =>
        data.type === "message" &&
        data.role === "assistant" &&
        data.messageId === body.data.messageId,
    );
    if (!source || !withMockSpace(source).canAskQuickQuestion || !reply) {
      return errorResponse("Conversation not found.", 404);
    }
    return jsonResponse(startQuickQuestionResponseSchema, {
      conversationId: forkMockConversation({
        actorIdentity: viewerIdentity(viewer),
        idempotencyKey: body.data.idempotencyKey,
        messageId: body.data.messageId,
        sourceConversationId: params.data.conversationId,
      }),
    });
  });
  app.get("/conversations/stats", () =>
    jsonResponse(conversationStatsReportSchema, readMockConversationStats()),
  );
  app.get("/conversations/:conversationId/events", (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    const query = conversationEventsQuerySchema.safeParse(c.req.query());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    if (!query.success) {
      return errorResponse("Invalid query parameters.", 400);
    }
    if (!readMockConversationDetail(params.data.conversationId)) {
      return errorResponse("Conversation not found.", 404);
    }
    if (
      "event" in query.data ||
      "message" in query.data ||
      "turn" in query.data
    ) {
      const around = readMockConversationEventsAround(
        params.data.conversationId,
        "event" in query.data
          ? { event: query.data.event }
          : "message" in query.data
            ? { message: query.data.message }
            : { turn: query.data.turn },
      );
      return around === "turn-not-found"
        ? errorResponse("Turn not found.", 404)
        : around === "message-not-found"
          ? errorResponse("Message not found.", 404)
          : around
            ? jsonResponse(conversationEventPageSchema, around)
            : errorResponse("Conversation not found.", 404);
    }
    // Mock details fit one page and have no unread cursor, so mock history
    // pages only backward from cursors.
    if (!("before" in query.data)) {
      return errorResponse("Invalid query parameters.", 400);
    }
    const report = readMockConversationEvents(
      params.data.conversationId,
      query.data.before,
      query.data.limit,
    );
    return report
      ? jsonResponse(conversationEventPageSchema, report)
      : errorResponse("Invalid conversation cursor.", 400);
  });
  app.get("/conversations/:conversationId/outline", (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const outline = readMockConversationOutline(params.data.conversationId);
    return outline
      ? jsonResponse(conversationOutlineSchema, outline)
      : errorResponse("Conversation not found.", 404);
  });
  app.get("/conversations/:conversationId/agents", (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const report = readMockChildAgentsReport(params.data.conversationId);
    return report
      ? jsonResponse(conversationChildAgentsReportSchema, report)
      : errorResponse("Conversation not found.", 404);
  });
  app.get("/conversations/:conversationId/questions", (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    const query = conversationQuestionsQuerySchema.safeParse(c.req.query());
    if (!params.success || !query.success) {
      return errorResponse("Invalid request.", 400);
    }
    return jsonResponse(
      conversationQuestionsReportSchema,
      readMockConversationQuestions(
        NOW_MS,
        params.data.conversationId,
        query.data.ids,
      ),
    );
  });
  app.get("/conversations/:conversationId/todos", (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const report = readMockConversationTodos(params.data.conversationId);
    return report
      ? jsonResponse(conversationTodosReportSchema, report)
      : errorResponse("Conversation not found.", 404);
  });
  app.get("/conversations/:conversationId/queued-messages", (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const report = readMockConversationPendingMessages(
      params.data.conversationId,
    );
    return report
      ? jsonResponse(conversationPendingMessagesReportSchema, report)
      : errorResponse("Conversation not found.", 404);
  });
  app.get("/conversations/:conversationId", (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    const query = conversationDetailQuerySchema.safeParse(c.req.query());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    if (!query.success) {
      return errorResponse("Invalid query parameters.", 400);
    }
    const report = readMockConversationDetailReport(
      params.data.conversationId,
      query.data,
    );
    if (!report) return errorResponse("Conversation not found.", 404);
    const { detail, mailbox } = report;
    return mailbox
      ? jsonResponse(conversationDetailWithMailboxReportSchema, {
          ...detail,
          mailbox,
        })
      : jsonResponse(conversationDetailReportSchema, detail);
  });
  app.put("/conversations/:conversationId/read-position", async (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = conversationReadPositionSchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    const result = markMockConversationRead(
      params.data.conversationId,
      body.data.lastReadSeq,
    );
    return result
      ? jsonResponse(conversationReadPositionSchema, result)
      : errorResponse("Conversation not found.", 404);
  });
  app.post("/conversations/:conversationId/catch-up", async (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = conversationCatchUpBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    if (!readMockConversationDetail(params.data.conversationId)) {
      return errorResponse("Conversation not found.", 404);
    }
    return jsonResponse(conversationCatchUpSchema, {
      needsYou: "Review the Safari fix on PR #12.",
      summary:
        "CI failed on Safari after you left. A fix was pushed to PR #12, and the checks pass now.",
    });
  });
  app.post("/conversations/:conversationId/continue-in-slack", async (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    const body = continueConversationInSlackBodySchema.safeParse(
      await c.req.json(),
    );
    if (!params.success || !body.success) {
      return errorResponse("Invalid request.", 400);
    }
    const result = continueMockConversationInSlack(
      params.data.conversationId,
      body.data.locationId,
    );
    return result
      ? jsonResponse(continueConversationInSlackResponseSchema, result)
      : errorResponse("Conversation or channel not found.", 404);
  });
  app.post("/conversations/archive", async (c) => {
    const body = archiveConversationsBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    if (body.data.filter === "done") {
      return jsonResponse(
        archiveConversationsResponseSchema,
        archiveMockDoneConversations(),
      );
    }
    const conversations = [];
    for (const { conversationId } of body.data.conversations ?? []) {
      const result = setMockConversationArchived(
        conversationId,
        body.data.archived,
        body.data.applyToChildren,
      );
      if (!result) return errorResponse("Conversation not found.", 404);
      if ("error" in result) return errorResponse(result.error, 409);
      conversations.push({ conversationId, archivedAt: result.archivedAt });
    }
    return jsonResponse(archiveConversationsResponseSchema, { conversations });
  });
  app.patch("/conversations/:conversationId/pin", async (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = pinConversationBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    const result = setMockConversationPinned(
      params.data.conversationId,
      body.data.pinned,
    );
    if (!result) return errorResponse("Conversation not found.", 404);
    if ("error" in result) return errorResponse(result.error, 409);
    return jsonResponse(pinConversationResponseSchema, result);
  });
  // Join and Leave of a root that is not a Lead.
  for (const [method, joined] of [
    ["PUT", true],
    ["DELETE", false],
  ] as const) {
    app.on(method, "/conversations/:conversationId/participants/me", (c) => {
      const params = conversationParamsSchema.safeParse(c.req.param());
      if (!params.success) {
        return errorResponse("Invalid route parameters.", 400);
      }
      const result = setMockConversationJoined(
        params.data.conversationId,
        joined,
      );
      return result
        ? jsonResponse(conversationJoinResponseSchema, {
            archivedAt: result.archivedAt,
          })
        : errorResponse("Conversation not found.", 404);
    });
  }
  app.patch("/conversations/:conversationId", async (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = updateConversationBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    const { conversationId } = params.data;
    const update = body.data;
    if (update.spaceRoot !== undefined) {
      return errorResponse("The mock does not make Space roots.", 400);
    }
    const response: UpdateConversationResponse = {};
    if (update.title !== undefined) {
      const renamed = setMockConversationTitle(conversationId, update.title);
      if (!renamed) return errorResponse("Conversation not found.", 404);
      response.title = renamed.title;
    }
    if (update.spaceId !== undefined) {
      const moved = moveMockConversationToSpace(conversationId, update.spaceId);
      if ("error" in moved) return errorResponse(moved.error, moved.status);
      response.space = moved.space;
    }
    if (update.deliveryPaused !== undefined) {
      const delivery = setMockConversationDeliveryPaused(
        conversationId,
        update.deliveryPaused,
      );
      if (!delivery) return errorResponse("Conversation not found.", 404);
      if ("error" in delivery) return errorResponse(delivery.error, 409);
      response.deliveryPaused = delivery.paused;
    }
    return jsonResponse(updateConversationResponseSchema, response);
  });
  app.put("/conversations/pin-order", async (c) => {
    const body = reorderPinnedConversationsBodySchema.safeParse(
      await c.req.json(),
    );
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    return jsonResponse(
      reorderPinnedConversationsResponseSchema,
      setMockPinOrder(body.data.conversationIds),
    );
  });
  app.patch("/conversations/:conversationId/auto-archive", async (c) => {
    const params = conversationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = conversationAutoArchiveSchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    const result = setMockConversationAutoArchive(
      params.data.conversationId,
      body.data.autoArchive,
    );
    return result
      ? jsonResponse(conversationAutoArchiveSchema, result)
      : errorResponse("Conversation not found.", 404);
  });
  // Every mock description image is the same chart.
  app.get(
    "/images/:id",
    () =>
      new Response(mockChartPng, {
        headers: {
          "cache-control": "private, no-store",
          "content-type": "image/png",
        },
      }),
  );
  // Fixed bodies so dashboard mock can exercise image, video, file, and text
  // preview attachment cards.
  app.get("/conversations/:conversationId/attachments/:attachmentId", (c) => {
    const conversationId = c.req.param("conversationId");
    const attachmentId = c.req.param("attachmentId");
    if (!conversationId || !attachmentId) {
      return errorResponse("Invalid route parameters.", 400);
    }
    if (!readMockConversationDetail(conversationId)) {
      return errorResponse("Conversation not found.", 404);
    }
    // A large Slack file that was deleted in Slack after Junior saw it.
    if (attachmentId === "qa-deleted-pending") {
      return errorResponse(
        "deleted-recording.mov is no longer available: The Slack file was deleted, or this app can no longer access it.",
        409,
      );
    }
    if (
      attachmentId === "qa-chart-png" ||
      attachmentId.startsWith("busy-image-")
    ) {
      return new Response(mockChartPng, {
        headers: {
          "cache-control": "private, no-store",
          "content-disposition": 'inline; filename="chart.png"',
          "content-type": "image/png",
          "content-length": String(mockChartPng.byteLength),
        },
      });
    }
    if (
      attachmentId === "qa-demo-mp4" ||
      attachmentId === "qa-recording-pending"
    ) {
      const filename =
        attachmentId === "qa-demo-mp4" ? "demo.mp4" : "standup-recording.mp4";
      return new Response(mockDemoMp4, {
        headers: {
          "cache-control": "private, no-store",
          "content-disposition": `${c.req.query("download") === "true" ? "attachment" : "inline"}; filename="${filename}"`,
          "content-type": "video/mp4",
          "content-length": String(mockDemoMp4.byteLength),
        },
      });
    }
    if (attachmentId === "qa-notes-txt") {
      const body = "mock attachment notes\n";
      return new Response(body, {
        headers: {
          "cache-control": "private, no-store",
          "content-disposition": 'attachment; filename="notes.txt"',
          "content-type": "text/plain",
          "content-length": String(Buffer.byteLength(body)),
        },
      });
    }
    if (attachmentId === "qa-readme-md") {
      const body =
        "# Release notes\n\nThis line wraps\nin the source.\n\n- Preview text files\n- Keep downloads\n\n```ts\nconst ok = true;\n```\n\nRead the [docs][docs].\n\n[docs]: https://example.com/docs\n";
      return new Response(body, {
        headers: {
          "cache-control": "private, no-store",
          "content-disposition": 'attachment; filename="README.md"',
          "content-type": "text/markdown",
          "content-length": String(Buffer.byteLength(body)),
        },
      });
    }
    return errorResponse("Attachment not found.", 404);
  });
  // Mock data changes only through this tab's writes, which refresh their
  // own reads, so the tokens stay fixed. Mock details have no tree token, so
  // the poll does not refresh them.
  app.get("/versions", () =>
    jsonResponse(versionsSchema, {
      conversationDetails: {},
      conversations: "mock",
      inboxItems: "mock",
      spend: "mock",
    }),
  );
  addMockInboxItemRoutes(app);
  registerMockSearchRoutes(app);
  app.get("/automations", (c) => {
    const report = readMockAutomationList();
    return jsonResponse(
      automationListSchema,
      mockAutomationCollection(report, new URL(c.req.url).searchParams),
    );
  });
  app.get("/automations/runs", () => {
    const automations = readMockAutomationList().automations;
    const runs = automations.flatMap((automation) => {
      const report = readMockAutomationExecutions(automation.id);
      return (report?.executions ?? []).map((run) => ({
        ...run,
        kind: automation.kind,
        automationId: automation.id,
        automationTitle: automation.title,
      }));
    });
    return jsonResponse(automationRunListSchema, {
      runs: runs.sort((left, right) =>
        right.executedAt.localeCompare(left.executedAt),
      ),
      truncated: false,
    });
  });
  app.get("/automations/:id", (c) => {
    const automation = readMockAutomationList().automations.find(
      (automation) => automation.id === c.req.param("id"),
    );
    return automation
      ? jsonResponse(automationSummarySchema, automation)
      : errorResponse("Automation not found.", 404);
  });
  app.get("/automations/:id/executions", (c) => {
    const params = automationParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const report = readMockAutomationExecutions(params.data.id);
    return report
      ? jsonResponse(automationExecutionListSchema, report)
      : errorResponse("Task not found.", 404);
  });

  return app;
}
