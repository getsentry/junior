import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import { createSpace, listSpaces, updateSpace } from "@/chat/spaces/store";
import { jsonResponse, throwApiError } from "../http";
import type { JuniorApiEnv } from "../route";
import {
  createSpaceBodySchema,
  spaceListQuerySchema,
  spaceListSchema,
  spaceSchema,
  updateSpaceBodySchema,
} from "../schema/space";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";
import {
  requireMemberSpace,
  spaceParamsValidator,
  spaceReport,
  spaceResponse,
} from "./access";
import { readConversationRollUps } from "../conversations/tree-state";

/** Create the routes that list, create, read, and change Spaces. */
export function createSpaceRoutes(options: {
  app: AppContext;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.get(
    "/",
    requireViewer,
    validateRequest("query", spaceListQuerySchema, "Invalid query parameters."),
    async (context) => {
      const spaces = await listSpaces(
        options.app,
        context.get("viewer").id,
        context.req.valid("query"),
      );
      // A Space shows the roll-up of its root's tree.
      const trees = await readConversationRollUps(
        options.app.sql.db(),
        spaces.map((space) => space.rootConversationId),
      );
      return jsonResponse(spaceListSchema, {
        spaces: spaces.map((space) => ({
          ...spaceReport(space),
          treeState: trees.get(space.rootConversationId),
        })),
      });
    },
  );

  app.post(
    "/",
    requireViewer,
    validateRequest("json", createSpaceBodySchema, "Invalid request body."),
    async (context) => {
      const body = context.req.valid("json");
      const space = await createSpace(options.app, {
        creator: context.get("viewer"),
        name: body.name,
        instructions: body.instructions ?? null,
        visibility: body.visibility,
      });
      return jsonResponse(spaceSchema, spaceReport(space), { status: 201 });
    },
  );

  app.get("/:spaceId", requireViewer, spaceParamsValidator, async (context) =>
    spaceResponse(
      options.app,
      context.get("viewer").id,
      context.req.valid("param").spaceId,
    ),
  );

  app.patch(
    "/:spaceId",
    requireViewer,
    spaceParamsValidator,
    validateRequest("json", updateSpaceBodySchema, "Invalid request body."),
    async (context) => {
      const viewerUserId = context.get("viewer").id;
      const { spaceId } = context.req.valid("param");
      const { visibility, ...changes } = context.req.valid("json");
      // A Space keeps the visibility it was created with. A different
      // audience needs a new Space.
      if (visibility !== undefined) {
        throwApiError(
          400,
          "A Space's visibility is set when it is created. Create a new Space for a different audience.",
        );
      }
      await requireMemberSpace(options.app, viewerUserId, spaceId);
      await updateSpace(options.app, spaceId, changes);
      return await spaceResponse(options.app, viewerUserId, spaceId);
    },
  );

  return app;
}
