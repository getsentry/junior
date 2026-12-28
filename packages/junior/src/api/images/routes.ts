import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import { decodeImageId } from "@/chat/images/ids";
import { readImage } from "@/chat/images/read";
import { throwApiError } from "@/operations/http";
import { imageResponse } from "@/chat/images/response";
import type { JuniorApiEnv } from "@/operations/route-env";
import { imageParamsSchema, imageQuerySchema } from "../schema/image";
import { validateRequest } from "@/operations/validation";
import { requireViewer } from "@/operations/viewer";

export function createImageRoutes(options: {
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  app.get(
    "/:id",
    requireViewer,
    validateRequest("param", imageParamsSchema, "Invalid route parameters."),
    validateRequest("query", imageQuerySchema, "Invalid image width."),
    async (context) => {
      const image = decodeImageId(options.app, context.req.valid("param").id);
      const { v, w } = context.req.valid("query");
      const served =
        image &&
        (await readImage(options.app, context.get("viewer"), image, w));
      if (!served) throwApiError(404, "Image not found.");
      return imageResponse(served, Boolean(v));
    },
  );
  return app;
}
