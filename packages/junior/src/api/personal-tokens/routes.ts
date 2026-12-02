import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import { jsonResponse, throwApiError } from "../http";
import type { JuniorApiEnv } from "../route";
import {
  createPersonalTokenBodySchema,
  createdPersonalTokenSchema,
  personalTokenListSchema,
  personalTokenParamsSchema,
  revokePersonalTokenResponseSchema,
} from "../schema/personal-token";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";
import {
  createPersonalToken,
  listPersonalTokens,
  revokePersonalToken,
} from "../../personal-tokens/store";
import { previewOriginBelongsTo } from "../../personal-tokens/preview-origins";

/** Create authenticated native personal-token list and action routes. */
export function createPersonalTokenRoutes(options: {
  app: Pick<AppContext, "sql" | "state">;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.get("/", requireViewer, async (context) => {
    const viewer = context.get("viewer");
    return jsonResponse(personalTokenListSchema, {
      tokens: await listPersonalTokens(options.app, viewer.email),
    });
  });

  app.post(
    "/",
    requireViewer,
    validateRequest(
      "json",
      createPersonalTokenBodySchema,
      "Invalid request body.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const body = context.req.valid("json");
      if (
        body.previewOrigin &&
        !(await previewOriginBelongsTo(options.app, {
          email: viewer.email,
          origin: body.previewOrigin,
        }))
      ) {
        throwApiError(403, "This Preview was not made for you.");
      }
      return jsonResponse(
        createdPersonalTokenSchema,
        await createPersonalToken(options.app, {
          email: viewer.email,
          name: body.name,
        }),
      );
    },
  );

  app.delete(
    "/:id",
    requireViewer,
    validateRequest(
      "param",
      personalTokenParamsSchema,
      "Invalid route parameters.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const { id } = context.req.valid("param");
      if (
        !(await revokePersonalToken(options.app, { email: viewer.email, id }))
      ) {
        throwApiError(404, "Personal API token not found.");
      }
      return jsonResponse(revokePersonalTokenResponseSchema, {
        revoked: true as const,
      });
    },
  );

  return app;
}
