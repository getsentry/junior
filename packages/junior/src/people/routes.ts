import { Hono } from "hono";
import { AVATAR_WIDTH } from "@/chat/identities/avatar";
import { readImage } from "@/chat/images/read";
import { jsonResponse, throwApiError } from "@/operations/http";
import { imageResponse } from "@/chat/images/response";
import type { OperationServices } from "@/operations/operation";
import type { JuniorApiEnv } from "@/operations/route-env";
import {
  actorDirectoryReportSchema,
  avatarParamsSchema,
} from "./schema/person";
import { validateRequest } from "@/operations/validation";
import { requireViewer } from "@/operations/viewer";
import { readPeopleList } from "./list";

export const PEOPLE_API_PATH = "/api/people";

export function createPeopleRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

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
