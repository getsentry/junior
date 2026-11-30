import { getAppContext } from "@/app/context";
import { Hono } from "hono";
import type { AppContext } from "@/app/context-types";
import { getSpaceRoot } from "@/chat/spaces/root";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import {
  setConversationArchive,
  stopArchivedWork,
} from "../conversations/archive";
import type { JuniorApiEnv } from "../route";
import { archiveSpaceBodySchema } from "../schema/space";
import { validateRequest } from "../validation";
import { requireViewer } from "../viewer";
import {
  requireMemberSpace,
  spaceParamsValidator,
  spaceResponse,
} from "./access";

/**
 * Create the route that archives or restores a Space. A Space is its root
 * Conversation, so this archives or restores the root's tree, as for any root,
 * and an archive stops the tree's running work.
 */
export function createSpaceArchiveRoutes(options: {
  app: AppContext;
  queue: ConversationWorkQueue;
}): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();

  app.patch(
    "/:spaceId/archive",
    requireViewer,
    spaceParamsValidator,
    validateRequest("json", archiveSpaceBodySchema, "Invalid request body."),
    async (context) => {
      const viewerUserId = context.get("viewer").id;
      const { spaceId } = context.req.valid("param");
      const { archived } = context.req.valid("json");
      const space = await requireMemberSpace(
        options.app,
        viewerUserId,
        spaceId,
      );
      const root = await getSpaceRoot(getAppContext(), spaceId);
      if (archived !== (space.archivedAt !== null)) {
        // A Space archive applies whatever the root did since the page read
        // it, so it does not check the root's activity.
        await setConversationArchive(
          options.app,
          archived
            ? {
                applyToChildren: true,
                archived: true,
                conversationId: root.conversationId,
              }
            : {
                applyToChildren: true,
                archived: false,
                conversationId: root.conversationId,
                userId: viewerUserId,
              },
        );
      }
      // A retry after a failed stop finds the Space archived, so it stops
      // what is still running.
      if (archived) {
        await stopArchivedWork(options.app, root.conversationId, options.queue);
      }
      return await spaceResponse(options.app, viewerUserId, spaceId);
    },
  );

  return app;
}
