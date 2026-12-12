import { serveOperation, type OperationServices } from "./api/operation";
import type { AppContext } from "./app/context-types";
import { waitUntil as vercelWaitUntil } from "@vercel/functions";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  REVALIDATED_READ_PATHS,
  revalidateContent,
} from "./api/content-version";
import {
  ATTACHMENT_UPLOADS_API_PATH,
  THREADS_API_PATH,
  createAttachmentUploadRoutes,
  createThreadRoutes,
} from "./threads/routes";
import { createObjectRoutes } from "./api/objects/routes";
import { jsonResponse } from "./api/http";
import { buildOpenApiDocument } from "./api/openapi";
import { operations } from "./api/operations";
import { JUNIOR_VERSION } from "./version";
import { getThreadStatsOperation } from "./threads/operations/get-thread-stats";
import { createImageRoutes } from "./api/images/routes";
import { createPeopleRoutes, PEOPLE_API_PATH } from "./people/routes";
import {
  createServiceAccountRoutes,
  SERVICE_ACCOUNTS_API_PATH,
} from "./api/service-accounts/routes";
import { INBOX_ITEMS_API_PATH, createInboxItemRoutes } from "./inbox/routes";
import type { JuniorApiEnv, JuniorApiVariables } from "./api/route";
import { apiErrorSchema } from "./api/schema/response";
import {
  healthReportSchema,
  pluginsSchema,
  runtimeInfoReportSchema,
  skillReportsSchema,
} from "./api/schema";
import { logException } from "./chat/logging";
import { createInboxItemShow } from "./chat/notifications/inbox-item-show";
import type { ThreadWorkQueue } from "./chat/task-execution/queue";
import { createVercelThreadWorkQueue } from "./chat/task-execution/vercel-queue";
import type { WaitUntilFn } from "./handlers/types";
import {
  readHealthReport,
  readPlugins,
  readRuntimeInfoReport,
  readSkillReports,
} from "./reporting";

export { authenticatePersonalToken } from "./personal-tokens/store";
export { authenticateApiBearerToken } from "./api/mcp/oauth/api-token";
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
export type { AppContext, ThreadWorkQueue, JuniorApiVariables };
export { jsonResponse, REVALIDATED_READ_PATHS, revalidateContent };

/** Options that `createApp()` passes through the dashboard. */
export interface JuniorApiOptions {
  /** The app context that `createApp()` built. Routes read config from it. */
  app: AppContext;
  /** Queue for accepted web input. Defaults to Vercel Queues. */
  conversationWorkQueue?: ThreadWorkQueue | undefined;
  /** Keeps background work alive after a response. Defaults to Vercel's. */
  waitUntil?: WaitUntilFn | undefined;
}

/** Create Junior's production REST API for authenticated dashboard consumers. */
export function createJuniorApi(options: JuniorApiOptions): Hono<JuniorApiEnv> {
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
    title: `${options.app.config.bot.name} API`,
    version: JUNIOR_VERSION,
  });
  app.get("/api/openapi.json", (context) => context.json(openApiDocument));
  app.get("/api/plugins", async () =>
    jsonResponse(pluginsSchema, await readPlugins(options.app)),
  );
  app.get("/api/skills", async () =>
    jsonResponse(skillReportsSchema, await readSkillReports(options.app)),
  );

  for (const path of REVALIDATED_READ_PATHS) app.use(path, revalidateContent);

  const queue =
    options.conversationWorkQueue ?? createVercelThreadWorkQueue(options.app);
  const waitUntil: WaitUntilFn =
    options.waitUntil ??
    ((task) => vercelWaitUntil(typeof task === "function" ? task() : task));
  const services: OperationServices = {
    app: options.app,
    attachmentStorage: options.app.attachmentStorage,
    queue,
    waitUntil,
  };
  // The hand-written `GET /:threadId` would read `stats` as a Thread id, so
  // this operation comes before it.
  serveOperation(app, getThreadStatsOperation, services);
  app.route(THREADS_API_PATH, createThreadRoutes(services));
  app.route(
    ATTACHMENT_UPLOADS_API_PATH,
    createAttachmentUploadRoutes(services),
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
  app.route(SERVICE_ACCOUNTS_API_PATH, createServiceAccountRoutes(services));
  app.route("/api/images", createImageRoutes({ app: options.app }));
  app.route("/api/objects", createObjectRoutes({ app: options.app }));
  app.route(PEOPLE_API_PATH, createPeopleRoutes(services));
  // Hand-written routes come first, so a static hand-written path wins over
  // an operation's `:param` path.
  for (const operation of operations) {
    if (operation === getThreadStatsOperation) continue;
    serveOperation(app, operation, services);
  }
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
