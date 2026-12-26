import { serveOperation } from "./api/serve-operation";
import type { OperationServices } from "./operations/operation";
import type { AppContext } from "./app/context-types";
import { waitUntil as vercelWaitUntil } from "@vercel/functions";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { REVALIDATED_READ_PATHS, revalidateContent } from "./api/revalidation";
import {
  ATTACHMENT_UPLOADS_API_PATH,
  THREADS_API_PATH,
  createAttachmentUploadRoutes,
  createThreadRoutes,
} from "./threads/routes";
import { createObjectRoutes } from "./api/objects/routes";
import { jsonResponse } from "./operations/http";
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
import type { JuniorApiEnv, JuniorApiVariables } from "./operations/route-env";
import { apiErrorSchema } from "./operations/schema/response";
import {
  healthReportSchema,
  pluginsSchema,
  runtimeInfoReportSchema,
  skillReportsSchema,
} from "./api/schema";
import { logException } from "./chat/logging";
import { createInboxItemShow } from "@/chat/slack/inbox-item-show";
import type { WaitUntilFn } from "./wait-until";
import { readHealthReport } from "./handlers/health";
import {
  readPlugins,
  readRuntimeInfoReport,
  readSkillReports,
} from "./reporting";

export { authenticatePersonalToken } from "./personal-tokens/store";
export { authenticateApiBearerToken } from "./api/oauth/api-token";
export { isAllowedDomain, parseEmail } from "./chat/identities/trust";
export {
  DEFAULT_USER_SETTINGS,
  readUserSettings,
  updateUserSettings,
  type UserSettings,
} from "./chat/identities/user-settings";
export {
  readViewerAvatarUrl,
  resolveViewerUser,
  updateViewerDisplayName,
} from "@/chat/identities/viewer";
export type { AppContext, JuniorApiVariables };
export { jsonResponse, REVALIDATED_READ_PATHS, revalidateContent };

export interface JuniorApiOptions {
  app: AppContext;
  waitUntil?: WaitUntilFn | undefined;
}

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

  const waitUntil: WaitUntilFn =
    options.waitUntil ??
    ((task) => vercelWaitUntil(typeof task === "function" ? task() : task));
  const services: OperationServices = {
    app: options.app,
    attachmentStorage: options.app.attachmentStorage,
    waitUntil,
  };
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
