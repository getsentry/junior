import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import { jsonResponse } from "@/api/http";
import type { JuniorApiEnv } from "@/api/route";
import { apiErrorSchema } from "@/api/schema/response";
import {
  inboxItemActionSchema,
  inboxItemCountQuerySchema,
  inboxItemCountSchema,
  inboxItemParamsSchema,
  inboxItemSchema,
  inboxItemWaitingConversationsSchema,
} from "@/api/schema/inbox-item";
import { validateRequest } from "@/api/validation";
import { requireViewer } from "@/api/viewer";
import { inboxItemReaderForUser } from "@/chat/inbox-items/access";
import {
  actOnInboxItem,
  InboxItemActionError,
} from "@/chat/inbox-items/actions";
import {
  countInboxItemsNeedingUserBySubject,
  listWaitingConversations,
} from "@/chat/inbox-items/waiting";
import type { InboxItemDelivery } from "@/chat/inbox-items/changes";
import { clearInboxWakeReasons } from "@/chat/inbox-snoozes/store";
import { countViewerSnoozes } from "@/chat/inbox-snoozes/viewer";
import { readLinkObjectType, readObjectLinkTypes } from "@/api/objects/resolve";
import {
  codeChangeSubjectProvider,
  readSubjectLinks,
  subjectKey,
} from "@/chat/inbox-items/subject-links";
import { serveOperation } from "@/api/operation";
import {
  getInboxItemOperation,
  INBOX_ITEM_ERROR_STATUS,
  searchInboxItemsOperation,
} from "./operations";
import { inboxItemPayloads } from "./payload";

function actionErrorResponse(error: unknown): Response {
  if (error instanceof InboxItemActionError) {
    return jsonResponse(
      apiErrorSchema,
      { error: error.message },
      { status: INBOX_ITEM_ERROR_STATUS[error.code] },
    );
  }
  throw error;
}

/** Where the API mounts these routes. */
export const INBOX_ITEMS_API_PATH = "/api/inbox-items";

/** Create the authenticated Inbox routes. */
export function createInboxItemRoutes(services: {
  app: AppContext;
  delivery: InboxItemDelivery;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  const operationServices = {
    app: services.app,
    queue: services.delivery.queue,
  };
  serveOperation(
    app,
    INBOX_ITEMS_API_PATH,
    searchInboxItemsOperation,
    operationServices,
  );
  app.get(
    "/count",
    requireViewer,
    validateRequest(
      "query",
      inboxItemCountQuerySchema,
      "Invalid inbox item count query.",
    ),
    async (context) => {
      const viewer = context.get("viewer");
      const query = context.req.valid("query");
      const db = services.app.sql.db();
      // One query counts the badge, both bundles, and the Automation alerts.
      // The snoozed count runs only when the request asks for it.
      const [subjects, snoozed] = await Promise.all([
        countInboxItemsNeedingUserBySubject(db, viewer.id),
        query.include.includes("snoozed")
          ? countViewerSnoozes(services.app, viewer)
          : 0,
      ]);
      // Pull requests count a code change's own asks. A question that cites
      // one is a decision: its subject has no link.
      const links = await readSubjectLinks(
        services.app,
        db,
        subjects.map((subject) => ({
          subject: { id: subject.subjectId, kind: subject.subjectKind },
        })),
      );
      // The Automations badge counts the alerts that its To do lists.
      let automations = 0;
      const linkTypes = readObjectLinkTypes(services.app, services.app.plugins);
      let codeChanges = 0;
      let decisions = 0;
      let needsViewer = 0;
      let todos = 0;
      for (const subject of subjects) {
        automations += subject.automations;
        needsViewer += subject.total;
        decisions += subject.decisions;
        todos += subject.todos;
        const key = {
          id: subject.subjectId,
          kind: subject.subjectKind,
        };
        const url = links.get(subjectKey(key));
        if (
          codeChangeSubjectProvider(key.kind, services.app.plugins) ||
          (url &&
            readLinkObjectType(services.app, url, linkTypes) === "code_change")
        ) {
          codeChanges += subject.total;
        }
      }
      return jsonResponse(inboxItemCountSchema, {
        ...(query.include.includes("automations")
          ? { automations }
          : undefined),
        codeChanges,
        decisions,
        needsViewer,
        snoozed,
        todos,
      });
    },
  );
  app.get("/waiting-conversations", requireViewer, async (context) => {
    const viewer = context.get("viewer");
    return jsonResponse(inboxItemWaitingConversationsSchema, {
      conversations: await listWaitingConversations(
        services.app.sql.db(),
        viewer.id,
      ),
    });
  });
  serveOperation(
    app,
    INBOX_ITEMS_API_PATH,
    getInboxItemOperation,
    operationServices,
  );
  app.post(
    "/:id/actions",
    requireViewer,
    validateRequest("param", inboxItemParamsSchema, "Invalid inbox item."),
    validateRequest("json", inboxItemActionSchema, "Invalid action."),
    async (context) => {
      const viewer = context.get("viewer");
      const body = context.req.valid("json");
      const { id } = context.req.valid("param");
      try {
        const item = await actOnInboxItem(services.app, {
          action: body.action,
          delivery: services.delivery,
          id,
          user: viewer,
          ...(body.action === "submit"
            ? { answer: { ...body.answer, requestId: id } }
            : undefined),
          ...(body.action === "done" && body.id
            ? { kindAction: body.id }
            : undefined),
        });
        // The viewer acted on the item, so it no longer says why it woke.
        await clearInboxWakeReasons(services.app.sql.db(), {
          inboxItemIds: [id],
          userId: viewer.id,
        });
        const [payload] = await inboxItemPayloads(
          services.app,
          [item],
          viewer,
          inboxItemReaderForUser(viewer),
        );
        return jsonResponse(inboxItemSchema, payload!);
      } catch (error) {
        return actionErrorResponse(error);
      }
    },
  );
  return app;
}
