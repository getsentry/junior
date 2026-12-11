import { Hono } from "hono";
import { AVATAR_WIDTH } from "@/chat/identities/avatar";
import { readImage } from "@/chat/images/read";
import type { WaitUntilFn } from "@/handlers/types";
import { jsonResponse, throwApiError } from "@/api/http";
import { imageResponse } from "@/api/images/response";
import type { OperationServices } from "@/api/operation";
import type { JuniorApiEnv } from "@/api/route";
import {
  actorDirectoryReportSchema,
  avatarParamsSchema,
} from "./schema/person";
import { validateRequest } from "@/api/validation";
import { requireViewer } from "@/api/viewer";
import { readPeopleList } from "./list";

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

  return app;
}
