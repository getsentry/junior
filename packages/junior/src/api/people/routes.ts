import { Hono } from "hono";
import { AVATAR_WIDTH } from "@/chat/identities/avatar";
import { readImage } from "@/chat/images/read";
import type { WaitUntilFn } from "@/handlers/types";
import { jsonResponse, throwApiError } from "../http";
import { imageResponse } from "../images/response";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import {
  actorDirectoryReportSchema,
  avatarParamsSchema,
} from "../schema/person";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";
import { readPeopleList } from "./list";
import { peopleOperations } from "./operations";

/** Where the API mounts these routes. */
export const PEOPLE_API_PATH = "/api/people";

/** Create the HTTP routes owned by the People API. */
export function createPeopleRoutes(
  services: OperationServices & { waitUntil: WaitUntilFn },
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  // Profile photos keep this stable path. The shared image code fetches and
  // scales them, so browsers never load them from Slack or Google.
  app.get(
    "/avatars/:identityId",
    requireViewer,
    validateRequest("param", avatarParamsSchema, "Invalid route parameters."),
    async (context) => {
      const { identityId } = context.req.valid("param");
      const served = await readImage(
        services.app,
        context.get("viewer"),
        { ref: identityId, source: "avatar" },
        AVATAR_WIDTH,
      );
      if (!served) throwApiError(404, "Avatar not found.");
      return imageResponse(served, context.req.query("v") !== undefined);
    },
  );

  // The list is a cached report that refreshes after the response.
  app.get("/", requireViewer, async () =>
    jsonResponse(
      actorDirectoryReportSchema,
      await readPeopleList({
        app: services.app,
        waitUntil: services.waitUntil,
      }),
    ),
  );

  for (const operation of peopleOperations) {
    serveOperation(app, PEOPLE_API_PATH, operation, services);
  }
  return app;
}
