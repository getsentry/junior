import type { OperationServices } from "./api/operation";
import type { AppContext } from "./app/context-types";
import { waitUntil as vercelWaitUntil } from "@vercel/functions";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  REVALIDATED_READ_PATHS,
  revalidateContent,
} from "./api/content-version";
import {
  CONVERSATIONS_API_PATH,
  createConversationRoutes,
} from "./api/conversations/routes";
import { createCodeRoutes } from "./api/code/routes";
import { createConnectionRoutes } from "./api/connections/routes";
import { createNotificationRoutes } from "./api/notifications/routes";
import { createObjectRoutes } from "./api/objects/routes";
import { jsonResponse, throwApiError } from "./api/http";
import { buildOpenApiDocument } from "./api/openapi";
import { operations } from "./api/operations";
import { JUNIOR_VERSION } from "./version";
import { createLocationRoutes } from "./api/locations/routes";
import { createImageRoutes } from "./api/images/routes";
import { createSpaceArchiveRoutes } from "./api/spaces/archive";
import { createSpaceConfigurationRoutes } from "./api/spaces/configuration";
import { createSpaceRoutes } from "./api/spaces/space";
import { createPeopleRoutes } from "./api/people/routes";
import { createPersonalTokenRoutes } from "./api/personal-tokens/routes";
import { createSearchRoutes } from "./api/search/routes";
import { createServiceAccountRoutes } from "./api/service-accounts/routes";
import { createCacheWarmingRoutes } from "./api/cache-warming/routes";
import { createGatewayProviderRoutes } from "./api/gateway-providers/routes";
import { createUserPageRoutes } from "./api/user-pages/routes";
import {
  AUTOMATIONS_API_PATH,
  createAutomationRoutes,
} from "./api/automations/routes";
import { createUserCustomizationRoutes } from "./api/user-customization/routes";
import {
  INBOX_ITEMS_API_PATH,
  createInboxItemRoutes,
} from "./api/inbox-items/routes";
import {
  createInboxSnoozeRoutes,
  INBOX_SNOOZES_API_PATH,
} from "./api/inbox-snoozes/routes";
import {
  createWorkspaceRoutes,
  WORKSPACES_API_PATH,
} from "./api/workspaces/routes";
import type { JuniorApiEnv, JuniorApiVariables } from "./api/route";
import { apiErrorSchema } from "./api/schema/response";
import {
  healthReportSchema,
  pluginOperationalReportFeedSchema,
  pluginsSchema,
  runtimeInfoReportSchema,
  skillDetailReportSchema,
  skillReportsSchema,
  statsReportSchema,
} from "./api/schema";
import { readStatsReport } from "./api/stats";
import { validateRequest } from "./api/validation";
import { readVersions } from "./api/versions";
import { requireViewer } from "./api/viewer";
import { versionsQuerySchema, versionsSchema } from "./api/schema/versions";
import { logException } from "./chat/logging";
import { createInboxItemShow } from "./chat/notifications/inbox-item-show";
import type { ConversationWorkQueue } from "./chat/task-execution/queue";
import { createVercelConversationWorkQueue } from "./chat/task-execution/vercel-queue";
import type { WaitUntilFn } from "./handlers/types";
import {
  readHealthReport,
  readPluginOperationalReportFeed,
  readPlugins,
  readRuntimeInfoReport,
  readSkillDetailReport,
  readSkillReports,
} from "./reporting";

export { authenticatePersonalToken } from "./personal-tokens/store";
export { isAllowedDomain, parseEmail } from "./chat/identities/trust";
export {
  DEFAULT_USER_SETTINGS,
  readUserSettings,
  updateUserSettings,
  type UserSettings,
} from "./api/user-settings";
export {
  readViewerAvatarUrl,
  resolveViewerUser,
  updateViewerDisplayName,
} from "./chat/plugins/viewer";
export type { AppContext, ConversationWorkQueue, JuniorApiVariables };
export { jsonResponse, REVALIDATED_READ_PATHS, revalidateContent };

/** Options that `createApp()` passes through the dashboard. */
export interface JuniorApiOptions {
  /** The app context that `createApp()` built. Routes read config from it. */
  app: AppContext;
  /** Queue for accepted web input. Defaults to Vercel Queues. */
  conversationWorkQueue?: ConversationWorkQueue | undefined;
  /** Keeps background work alive after a response. Defaults to Vercel's. */
  waitUntil?: WaitUntilFn | undefined;
}

/** Create Junior's production REST API for authenticated dashboard consumers. */
export function createJuniorApi(options: JuniorApiOptions): Hono<JuniorApiEnv> {
  const { bot } = options.app.config;
  const app = new Hono<JuniorApiEnv>();

  app.get("/api/health", async () =>
    jsonResponse(healthReportSchema, readHealthReport()),
  );
  app.get("/api/runtime", async () =>
    jsonResponse(
      runtimeInfoReportSchema,
      await readRuntimeInfoReport(options.app),
    ),
  );
  const openApiDocument = buildOpenApiDocument(operations, {
    title: `${options.app.config.bot.userName} API`,
    version: JUNIOR_VERSION,
  });
  app.get("/api/openapi.json", (context) => context.json(openApiDocument));
  app.get("/api/plugins", async () =>
    jsonResponse(pluginsSchema, await readPlugins(options.app)),
  );
  app.get("/api/skills", async () =>
    jsonResponse(skillReportsSchema, await readSkillReports(options.app)),
  );
  app.get("/api/skills/:name", async (context) => {
    const skill = await readSkillDetailReport(
      options.app,
      context.req.param("name"),
    );
    if (!skill) throwApiError(404, "Skill not found.");
    return jsonResponse(skillDetailReportSchema, skill);
  });
  app.get("/api/plugin-reports", async () =>
    jsonResponse(
      pluginOperationalReportFeedSchema,
      await readPluginOperationalReportFeed(options.app),
    ),
  );
  app.get("/api/stats", async () =>
    jsonResponse(statsReportSchema, await readStatsReport(options.app)),
  );
  app.get(
    "/api/versions",
    requireViewer,
    validateRequest("query", versionsQuerySchema, "Invalid query parameters."),
    async (context) =>
      jsonResponse(
        versionsSchema,
        await readVersions(
          options.app.sql.db(),
          context.get("viewer"),
          context.req.valid("query"),
        ),
        { headers: { "cache-control": "private, no-store" } },
      ),
  );

  for (const path of REVALIDATED_READ_PATHS) app.use(path, revalidateContent);

  const queue =
    options.conversationWorkQueue ??
    createVercelConversationWorkQueue(options.app);
  const waitUntil: WaitUntilFn =
    options.waitUntil ??
    ((task) => vercelWaitUntil(typeof task === "function" ? task() : task));
  const services: OperationServices = {
    app: options.app,
    attachmentStorage: options.app.attachmentStorage,
    queue,
  };
  app.route(
    CONVERSATIONS_API_PATH,
    createConversationRoutes({ ...services, waitUntil }),
  );
  app.route(
    INBOX_ITEMS_API_PATH,
    createInboxItemRoutes({
      ...services,
      delivery: {
        queue,
        show: createInboxItemShow(options.app, () =>
          options.app.slackAdapter(),
        ),
      },
    }),
  );
  app.route(INBOX_SNOOZES_API_PATH, createInboxSnoozeRoutes(services));
  app.route("/api/code", createCodeRoutes({ app: options.app }));
  app.route("/api/connections", createConnectionRoutes({ app: options.app }));
  app.route(
    "/api/notifications",
    createNotificationRoutes({
      agentName: bot.userName,
      app: options.app,
    }),
  );
  app.route(
    "/api/personal-tokens",
    createPersonalTokenRoutes({ app: options.app }),
  );
  app.route(
    "/api/service-accounts",
    createServiceAccountRoutes({ app: options.app, botName: bot.userName }),
  );
  app.route(
    "/api/cache-warming",
    createCacheWarmingRoutes({ app: options.app, models: bot }),
  );
  app.route(
    "/api/gateway-providers",
    createGatewayProviderRoutes({ app: options.app, warmed: bot }),
  );
  app.route("/api/images", createImageRoutes({ app: options.app }));
  app.route("/api/objects", createObjectRoutes({ app: options.app }));
  app.route("/api/people", createPeopleRoutes({ app: options.app, waitUntil }));
  app.route("/api/locations", createLocationRoutes({ app: options.app }));
  app.route("/api/search", createSearchRoutes({ app: options.app }));
  app.route("/api/spaces", createSpaceRoutes({ app: options.app }));
  app.route(
    "/api/spaces",
    createSpaceArchiveRoutes({ app: options.app, queue }),
  );
  app.route(
    "/api/spaces",
    createSpaceConfigurationRoutes({ app: options.app }),
  );
  app.route("/api/user-pages", createUserPageRoutes({ app: options.app }));
  app.route(
    "/api/user-customization",
    createUserCustomizationRoutes({ app: options.app }),
  );
  app.route(AUTOMATIONS_API_PATH, createAutomationRoutes(services));
  app.route(WORKSPACES_API_PATH, createWorkspaceRoutes(services));
  app.notFound(() =>
    jsonResponse(
      apiErrorSchema,
      { error: "Resource not found." },
      {
        status: 404,
      },
    ),
  );
  app.onError((error, _context) => {
    if (error instanceof HTTPException) {
      if (error.res) return error.res;
      return jsonResponse(
        apiErrorSchema,
        { error: error.message || "Request failed." },
        { status: error.status },
      );
    }
    logException(error, "api.unhandled.exception");
    return jsonResponse(
      apiErrorSchema,
      { error: "Internal Server Error" },
      { status: 500 },
    );
  });

  return app;
}
