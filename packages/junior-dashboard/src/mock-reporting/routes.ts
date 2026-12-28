import { mockAutomationCollection } from "./automation-collection";
import { mockAutomationModels } from "./automation-models";
import { Hono } from "hono";
import { jsonResponse, type JuniorApiVariables } from "@sentry/junior/api";
import type { User } from "@sentry/junior-plugin-api";
import {
  acceptedThreadMessageSchema,
  attachmentUploadSchema,
  createAttachmentUploadBodySchema,
  createThreadBodySchema,
  createThreadMessageBodySchema,
  startQuickQuestionBodySchema,
  startQuickQuestionResponseSchema,
  webMessageId,
  archiveThreadsBodySchema,
  archiveThreadsResponseSchema,
  pinThreadBodySchema,
  pinThreadResponseSchema,
  reorderPinnedThreadsBodySchema,
  reorderPinnedThreadsResponseSchema,
  threadAutoArchiveSchema,
  threadJoinResponseSchema,
  threadChildAgentsReportSchema,
  threadDetailQuerySchema,
  threadDetailReportSchema,
  threadDetailWithMailboxReportSchema,
  threadEventPageSchema,
  threadEventsQuerySchema,
  threadFeedQuerySchema,
  threadFeedSchema,
  threadParamsSchema,
  continueThreadInSlackBodySchema,
  continueThreadInSlackResponseSchema,
  threadReadPositionSchema,
  threadOutlineSchema,
  threadPendingMessagesReportSchema,
  threadStatsReportSchema,
  threadQuestionsQuerySchema,
  threadQuestionsReportSchema,
  threadTodosReportSchema,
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
  automationModelsSchema,
  automationParamsSchema,
  automationSummarySchema,
  automationRunListSchema,
  threadCatchUpBodySchema,
  threadCatchUpSchema,
  DEFAULT_NOTIFICATION_SCHEDULE,
  notificationScheduleSchema,
  notificationSettingsSchema,
  automationLiveActivitySchema,
  liveActivitySettingsBodySchema,
  liveActivitySettingsSchema,
  threadLiveActivitySchema,
  type NotificationSchedule,
  updateThreadBodySchema,
  updateThreadResponseSchema,
  type UpdateThreadResponse,
  type ArtifactComments,
} from "@sentry/junior/api/schema";
import { mockChartPng } from "./chart-png";
import { mockHtmlPage } from "./html-page";
import { errorResponse } from "./errors";
import { mountMockPeopleRoutes } from "./people-routes";
import { registerMockCodeChangeSearchRoutes } from "./code-change-search";
import { registerMockSearchRoutes } from "./search-routes";
import { mockDemoMp4 } from "./demo-mp4";
import {
  readMockChildAgentsReport,
  readMockThreadDetailReport,
  readMockThreadFeedPage,
} from "./thread-reports";
import { MOCK_AVATAR_SVG, readMockObjectLinks } from "./objects";
import { readMockThreadOutline } from "./outline";
import {
  answerMockInboxItemByReply,
  readMockThreadQuestions,
} from "./inbox-items";
import { markMockThreadRead } from "./read-positions";
import { readMockCodeRepository } from "./code-repository";
import {
  NOW_MS,
  continueMockThreadInSlack,
  readMockThreadDetail,
  readMockThreadEvents,
  readMockThreadEventsAround,
  readMockThreadPendingMessages,
  readMockThreadStats,
  readMockCodeOverview,
  readMockLocationDetail,
  readMockLocationDirectory,
  readMockPluginReports,
  readMockAutomationExecutions,
  readMockAutomationList,
  setMockThreadArchived,
  setMockThreadPinned,
  setMockThreadDeliveryPaused,
  setMockThreadJoined,
  setMockPinOrder,
  setMockThreadTitle,
  setMockThreadAutoArchive,
  archiveMockDoneThreads,
} from "./fixtures";
import { createMockThread, forkMockThread, recordMockSend } from "./sends";
import {
  readMockCacheHealth,
  readMockCacheWarmingSavings,
} from "./cache-warming";
import { addMockInboxItemRoutes } from "./inbox-item-routes";
import { readMockThreadTodos } from "./todos";
import {
  addMockThreadSpaceRoutes,
  createMockLeads,
  createMockSpaceRoutes,
  mockSpaceForWork,
  startMockThreadInSpace,
  withMockSpace,
  moveMockThreadToSpace,
} from "./spaces";

function viewerIdentity(viewer: User) {
  return { email: viewer.email, fullName: viewer.displayName ?? viewer.email };
}

async function acceptMockSend(
  threadId: string,
  body: {
    artifactComments?: ArtifactComments | undefined;
    idempotencyKey: string;
    message: string;
  },
  viewer: User,
): Promise<Response> {
  const messageId = await webMessageId({
    threadId,
    idempotencyKey: body.idempotencyKey,
  });
  const status = recordMockSend(threadId, {
    actorIdentity: viewerIdentity(viewer),
    artifactComments: body.artifactComments,
    messageId,
    text: body.message,
  });
  return jsonResponse(acceptedThreadMessageSchema, {
    threadId,
    messageId,
    status,
  });
}

export function readMockNotificationSettings(
  schedule: NotificationSchedule = DEFAULT_NOTIFICATION_SCHEDULE,
) {
  return {
    devices: [],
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

const MOCK_LIVE_ACTIVITY_SETTINGS = {
  available: true,
  pinnedThreads: false,
  staleMinutes: 60,
};

export function createMockReportingApi(): Hono<{
  Variables: JuniorApiVariables;
}> {
  const app = new Hono<{ Variables: JuniorApiVariables }>();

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

  app.get("/threads/:threadId/live-activity", () =>
    jsonResponse(threadLiveActivitySchema, { enabled: false, pinned: false }),
  );
  app.put("/threads/:threadId/live-activity", async (c) => {
    const body = automationLiveActivitySchema.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!body.success) return errorResponse("Invalid request body.", 400);
    return jsonResponse(threadLiveActivitySchema, {
      enabled: body.data.enabled,
      pinned: false,
    });
  });
  app.get("/automations/:id/live-activity", () =>
    jsonResponse(automationLiveActivitySchema, { enabled: false }),
  );
  app.put("/automations/:id/live-activity", async (c) => {
    const body = automationLiveActivitySchema.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!body.success) return errorResponse("Invalid request body.", 400);
    return jsonResponse(automationLiveActivitySchema, body.data);
  });
  app.get("/live-activities/settings", () =>
    jsonResponse(liveActivitySettingsSchema, MOCK_LIVE_ACTIVITY_SETTINGS),
  );
  app.put("/live-activities/settings", async (c) => {
    const body = liveActivitySettingsBodySchema.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!body.success) return errorResponse("Invalid request body.", 400);
    return jsonResponse(liveActivitySettingsSchema, {
      ...MOCK_LIVE_ACTIVITY_SETTINGS,
      ...body.data,
    });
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
  addMockThreadSpaceRoutes(app);
  app.get("/threads", (c) => {
    const query = threadFeedQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return errorResponse("Invalid query parameters.", 400);
    }
    const viewer = c.get("viewer");
    if (query.data.q && viewer) createMockLeads(viewer);
    const page = readMockThreadFeedPage(query.data, new URL(c.req.url).origin);
    return page
      ? jsonResponse(threadFeedSchema, page)
      : errorResponse("Invalid conversation feed cursor.", 400);
  });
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
  app.post("/threads", async (c) => {
    const viewer = c.get("viewer");
    if (!viewer) return errorResponse("Sign in to send messages.", 401);
    const body = createThreadBodySchema.safeParse(await c.req.json());
    if (!body.success) return errorResponse("Invalid request body.", 400);
    const { spaceId, ...create } = body.data;
    const target = spaceId ? mockSpaceForWork(spaceId) : undefined;
    if (target && "error" in target)
      return errorResponse(target.error, target.status);
    const threadId = createMockThread({
      actorIdentity: viewerIdentity(viewer),
      ...create,
    });
    if (spaceId) startMockThreadInSpace(threadId, spaceId);
    return acceptMockSend(threadId, body.data, viewer);
  });
  app.post("/threads/:threadId/messages", async (c) => {
    const viewer = c.get("viewer");
    if (!viewer) return errorResponse("Sign in to send messages.", 401);
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) return errorResponse("Invalid route parameters.", 400);
    const body = createThreadMessageBodySchema.safeParse(await c.req.json());
    if (!body.success) return errorResponse("Invalid request body.", 400);
    if (!readMockThreadDetail(params.data.threadId)) {
      return errorResponse("Thread not found.", 404);
    }
    answerMockInboxItemByReply(NOW_MS, params.data.threadId, body.data.message);
    return acceptMockSend(params.data.threadId, body.data, viewer);
  });
  app.post("/threads/:threadId/quick-questions", async (c) => {
    const viewer = c.get("viewer");
    if (!viewer) return errorResponse("Sign in to ask a Quick question.", 401);
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) return errorResponse("Invalid route parameters.", 400);
    const body = startQuickQuestionBodySchema.safeParse(await c.req.json());
    if (!body.success) return errorResponse("Invalid request body.", 400);
    const source = readMockThreadDetail(params.data.threadId);
    const reply = source?.events.find(
      ({ data }) =>
        data.type === "message" &&
        data.role === "assistant" &&
        data.messageId === body.data.messageId,
    );
    if (!source || !withMockSpace(source).canAskQuickQuestion || !reply) {
      return errorResponse("Thread not found.", 404);
    }
    return jsonResponse(startQuickQuestionResponseSchema, {
      threadId: forkMockThread({
        actorIdentity: viewerIdentity(viewer),
        idempotencyKey: body.data.idempotencyKey,
        messageId: body.data.messageId,
        sourceThreadId: params.data.threadId,
      }),
    });
  });
  app.get("/threads/stats", () =>
    jsonResponse(threadStatsReportSchema, readMockThreadStats()),
  );
  app.get("/threads/:threadId/events", (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    const query = threadEventsQuerySchema.safeParse(c.req.query());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    if (!query.success) {
      return errorResponse("Invalid query parameters.", 400);
    }
    if (!readMockThreadDetail(params.data.threadId)) {
      return errorResponse("Thread not found.", 404);
    }
    if (
      "event" in query.data ||
      "message" in query.data ||
      "turn" in query.data
    ) {
      const around = readMockThreadEventsAround(
        params.data.threadId,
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
            ? jsonResponse(threadEventPageSchema, around)
            : errorResponse("Thread not found.", 404);
    }
    if (!("before" in query.data)) {
      return errorResponse("Invalid query parameters.", 400);
    }
    const report = readMockThreadEvents(
      params.data.threadId,
      query.data.before,
      query.data.limit,
    );
    return report
      ? jsonResponse(threadEventPageSchema, report)
      : errorResponse("Invalid conversation cursor.", 400);
  });
  app.get("/threads/:threadId/outline", (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const outline = readMockThreadOutline(params.data.threadId);
    return outline
      ? jsonResponse(threadOutlineSchema, outline)
      : errorResponse("Thread not found.", 404);
  });
  app.get("/threads/:threadId/agents", (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const report = readMockChildAgentsReport(params.data.threadId);
    return report
      ? jsonResponse(threadChildAgentsReportSchema, report)
      : errorResponse("Thread not found.", 404);
  });
  app.get("/threads/:threadId/questions", (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    const query = threadQuestionsQuerySchema.safeParse(c.req.query());
    if (!params.success || !query.success) {
      return errorResponse("Invalid request.", 400);
    }
    return jsonResponse(
      threadQuestionsReportSchema,
      readMockThreadQuestions(NOW_MS, params.data.threadId, query.data.ids),
    );
  });
  app.get("/threads/:threadId/todos", (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const report = readMockThreadTodos(params.data.threadId);
    return report
      ? jsonResponse(threadTodosReportSchema, report)
      : errorResponse("Thread not found.", 404);
  });
  app.get("/threads/:threadId/queued-messages", (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const report = readMockThreadPendingMessages(params.data.threadId);
    return report
      ? jsonResponse(threadPendingMessagesReportSchema, report)
      : errorResponse("Thread not found.", 404);
  });
  app.get("/threads/:threadId", (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    const query = threadDetailQuerySchema.safeParse(c.req.query());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    if (!query.success) {
      return errorResponse("Invalid query parameters.", 400);
    }
    const report = readMockThreadDetailReport(params.data.threadId, query.data);
    if (!report) return errorResponse("Thread not found.", 404);
    const { detail, mailbox } = report;
    return mailbox
      ? jsonResponse(threadDetailWithMailboxReportSchema, {
          ...detail,
          mailbox,
        })
      : jsonResponse(threadDetailReportSchema, detail);
  });
  app.put("/threads/:threadId/read-position", async (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = threadReadPositionSchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    const result = markMockThreadRead(
      params.data.threadId,
      body.data.lastReadSeq,
    );
    return result
      ? jsonResponse(threadReadPositionSchema, result)
      : errorResponse("Thread not found.", 404);
  });
  app.post("/threads/:threadId/catch-up", async (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = threadCatchUpBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    if (!readMockThreadDetail(params.data.threadId)) {
      return errorResponse("Thread not found.", 404);
    }
    return jsonResponse(threadCatchUpSchema, {
      needsYou: "Review the Safari fix on PR #12.",
      summary:
        "CI failed on Safari after you left. A fix was pushed to PR #12, and the checks pass now.",
    });
  });
  app.post("/threads/:threadId/continue-in-slack", async (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    const body = continueThreadInSlackBodySchema.safeParse(await c.req.json());
    if (!params.success || !body.success) {
      return errorResponse("Invalid request.", 400);
    }
    const result = continueMockThreadInSlack(
      params.data.threadId,
      body.data.locationId,
    );
    return result
      ? jsonResponse(continueThreadInSlackResponseSchema, result)
      : errorResponse("Conversation or channel not found.", 404);
  });
  app.post("/threads/archive", async (c) => {
    const body = archiveThreadsBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    if (body.data.filter === "done") {
      return jsonResponse(
        archiveThreadsResponseSchema,
        archiveMockDoneThreads(),
      );
    }
    const conversations = [];
    for (const { threadId } of body.data.threads ?? []) {
      const result = setMockThreadArchived(
        threadId,
        body.data.archived,
        body.data.applyToChildren,
      );
      if (!result) return errorResponse("Thread not found.", 404);
      if ("error" in result) return errorResponse(result.error, 409);
      conversations.push({ threadId, archivedAt: result.archivedAt });
    }
    return jsonResponse(archiveThreadsResponseSchema, {
      threads: conversations,
    });
  });
  app.patch("/threads/:threadId/pin", async (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = pinThreadBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    const result = setMockThreadPinned(params.data.threadId, body.data.pinned);
    if (!result) return errorResponse("Thread not found.", 404);
    if ("error" in result) return errorResponse(result.error, 409);
    return jsonResponse(pinThreadResponseSchema, result);
  });
  for (const [method, joined] of [
    ["PUT", true],
    ["DELETE", false],
  ] as const) {
    app.on(method, "/threads/:threadId/participants/me", (c) => {
      const params = threadParamsSchema.safeParse(c.req.param());
      if (!params.success) {
        return errorResponse("Invalid route parameters.", 400);
      }
      const result = setMockThreadJoined(params.data.threadId, joined);
      return result
        ? jsonResponse(threadJoinResponseSchema, {
            archivedAt: result.archivedAt,
          })
        : errorResponse("Thread not found.", 404);
    });
  }
  app.patch("/threads/:threadId", async (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = updateThreadBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    const { threadId } = params.data;
    const update = body.data;
    const response: UpdateThreadResponse = {};
    if (update.title !== undefined) {
      const renamed = setMockThreadTitle(threadId, update.title);
      if (!renamed) return errorResponse("Thread not found.", 404);
      response.title = renamed.title;
    }
    if (update.spaceId !== undefined) {
      const moved = moveMockThreadToSpace(threadId, update.spaceId);
      if ("error" in moved) return errorResponse(moved.error, moved.status);
      response.space = moved.space;
    }
    if (update.deliveryPaused !== undefined) {
      const delivery = setMockThreadDeliveryPaused(
        threadId,
        update.deliveryPaused,
      );
      if (!delivery) return errorResponse("Thread not found.", 404);
      if ("error" in delivery) return errorResponse(delivery.error, 409);
      response.deliveryPaused = delivery.paused;
    }
    return jsonResponse(updateThreadResponseSchema, response);
  });
  app.put("/threads/pin-order", async (c) => {
    const body = reorderPinnedThreadsBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    return jsonResponse(
      reorderPinnedThreadsResponseSchema,
      setMockPinOrder(body.data.threadIds),
    );
  });
  app.patch("/threads/:threadId/auto-archive", async (c) => {
    const params = threadParamsSchema.safeParse(c.req.param());
    if (!params.success) {
      return errorResponse("Invalid route parameters.", 400);
    }
    const body = threadAutoArchiveSchema.safeParse(await c.req.json());
    if (!body.success) {
      return errorResponse("Invalid request body.", 400);
    }
    const result = setMockThreadAutoArchive(
      params.data.threadId,
      body.data.autoArchive,
    );
    return result
      ? jsonResponse(threadAutoArchiveSchema, result)
      : errorResponse("Thread not found.", 404);
  });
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
  app.get("/threads/:threadId/attachments/:attachmentId", (c) => {
    const threadId = c.req.param("threadId");
    const attachmentId = c.req.param("attachmentId");
    if (!threadId || !attachmentId) {
      return errorResponse("Invalid route parameters.", 400);
    }
    if (!readMockThreadDetail(threadId)) {
      return errorResponse("Thread not found.", 404);
    }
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
    if (attachmentId === "qa-options-html") {
      return new Response(mockHtmlPage, {
        headers: {
          "cache-control": "private, no-store",
          "content-disposition":
            'attachment; filename="empty-state-options.html"',
          "content-type": "text/html",
          "content-length": String(mockHtmlPage.byteLength),
        },
      });
    }
    return errorResponse("Attachment not found.", 404);
  });
  app.get("/versions", () =>
    jsonResponse(versionsSchema, {
      threadDetails: {},
      threads: "mock",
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
  app.get("/automations/models", () =>
    jsonResponse(automationModelsSchema, mockAutomationModels),
  );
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
