import { Hono } from "hono";
import type { AppContext } from "@/app/context-types";
import { AVATAR_WIDTH } from "@/chat/identities/avatar";
import { readImage } from "@/chat/images/read";
import type { WaitUntilFn } from "@/handlers/types";
import {
  readableSlackTeamId,
  readConversationAccessFromSql,
} from "../conversations/access";
import { jsonResponse, throwApiError } from "../http";
import { imageResponse } from "../images/response";
import type { JuniorApiEnv } from "../route";
import {
  actorDirectoryReportSchema,
  actorProfileReportSchema,
  avatarParamsSchema,
  peopleSearchQuerySchema,
  peopleSearchReportSchema,
  personParamsSchema,
  personCardReportSchema,
  personalSpendReportSchema,
} from "../schema/person";
import {
  userSearchQuerySchema,
  userSearchReportSchema,
} from "../schema/user-search";
import { codePersonReportSchema, personCodeQuerySchema } from "../schema/code";
import { pluginOperationalReportFeedSchema } from "../../reporting-schema";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";
import { readPersonCard } from "./card";
import { readPeopleCode } from "./code";
import { readPeopleList } from "./list";
import { readPeoplePluginReports } from "./plugin-reports";
import { readPeopleProfileFromSql } from "./profile.query";
import { readPeopleSearchFromSql } from "./search.query";
import { readPersonalSpendFromSql } from "./spend.query";
import { searchUsersForViewer } from "./user-search";

/** Create the HTTP routes owned by the People API. */
export function createPeopleRoutes(options: {
  app: AppContext;
  waitUntil: WaitUntilFn;
}): Hono<JuniorApiEnv> {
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
        options.app,
        context.get("viewer"),
        { ref: identityId, source: "avatar" },
        AVATAR_WIDTH,
      );
      if (!served) throwApiError(404, "Avatar not found.");
      return imageResponse(served, context.req.query("v") !== undefined);
    },
  );

  app.get("/me/spend", requireViewer, async (context) => {
    const viewer = context.get("viewer");
    return jsonResponse(
      personalSpendReportSchema,
      await readPersonalSpendFromSql(options.app.sql.db(), viewer.email),
    );
  });

  app.get("/", async () =>
    jsonResponse(
      actorDirectoryReportSchema,
      await readPeopleList({
        app: options.app,
        waitUntil: options.waitUntil,
      }),
    ),
  );

  // Before `/:email`, which would also match `/search` and `/user-search`.
  app.get(
    "/search",
    requireViewer,
    validateRequest("query", peopleSearchQuerySchema, "Invalid search query."),
    async (context) => {
      const { conversationId, q } = context.req.valid("query");
      const slackTeamId = conversationId
        ? readableSlackTeamId(
            (
              await readConversationAccessFromSql(
                options.app.sql.db(),
                [conversationId],
                context.get("viewer"),
              )
            ).get(conversationId),
          )
        : undefined;
      return jsonResponse(peopleSearchReportSchema, {
        people: await readPeopleSearchFromSql(
          options.app.sql.db(),
          q,
          slackTeamId,
        ),
      });
    },
  );

  // The people picker: Users to add to one Space or Conversation.
  app.get(
    "/user-search",
    requireViewer,
    validateRequest("query", userSearchQuerySchema, "Invalid search query."),
    async (context) =>
      jsonResponse(userSearchReportSchema, {
        users: await searchUsersForViewer(
          options.app.sql.db(),
          context.get("viewer"),
          context.req.valid("query"),
        ),
      }),
  );

  app.get(
    "/:email/plugin-reports",
    requireViewer,
    validateRequest("param", personParamsSchema, "Invalid route parameters."),
    async (context) => {
      const { email } = context.req.valid("param");
      const viewer = context.get("viewer");
      return jsonResponse(
        pluginOperationalReportFeedSchema,
        await readPeoplePluginReports(options.app, { email, viewer }),
      );
    },
  );

  app.get(
    "/:email/card",
    requireViewer,
    validateRequest("param", personParamsSchema, "Invalid route parameters."),
    async (context) =>
      jsonResponse(
        personCardReportSchema,
        await readPersonCard(
          options.app,
          options.app.sql.db(),
          options.app.state,
          context.req.valid("param").email,
          context.get("viewer"),
        ),
        // The card holds what this viewer may read. Only this browser keeps
        // it, as long as the server cache does.
        {
          headers: {
            "cache-control": "private, max-age=60",
            vary: "Authorization, Cookie",
          },
        },
      ),
  );

  app.get(
    "/:email/code",
    validateRequest("param", personParamsSchema, "Invalid route parameters."),
    validateRequest("query", personCodeQuerySchema, "Invalid code query."),
    async (context) => {
      const { email } = context.req.valid("param");
      const { cursor } = context.req.valid("query");
      return jsonResponse(
        codePersonReportSchema,
        await readPeopleCode(
          options.app,
          options.app.sql.db(),
          email,
          cursor,
          context.get("viewer"),
        ),
      );
    },
  );

  app.get(
    "/:email",
    validateRequest("param", personParamsSchema, "Invalid route parameters."),
    async (context) => {
      const { email } = context.req.valid("param");
      const viewer = context.get("viewer");
      return jsonResponse(
        actorProfileReportSchema,
        await readPeopleProfileFromSql(
          options.app,
          options.app.sql.db(),
          email,
          viewer ? { viewer } : {},
        ),
      );
    },
  );

  return app;
}
