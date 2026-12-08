import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  setConversationArchive,
  stopArchivedWork,
} from "@/conversations/archive";
import { requireMemberSpace, requireSpace, spaceReport } from "../access";
import { getSpaceRoot } from "../root";
import {
  archiveSpaceBodySchema,
  spaceIdFields,
  spaceSchema,
} from "../schema/space";

/**
 * Archive or restore a Space. A Space is its root Conversation, so this
 * archives or restores the root's tree, and an archive stops the tree's
 * running work.
 */
export const archiveSpaceOperation = defineOperation({
  name: "archiveSpace",
  description:
    "Archive or restore a space that you are a member of, with all of its conversations.",
  input: archiveSpaceBodySchema.safeExtend(spaceIdFields),
  output: spaceSchema,
  annotations: writeAnnotations,
  run: async (viewer, { archived, spaceId }, { app, queue }) => {
    const space = await requireMemberSpace(app, viewer.id, spaceId);
    const root = await getSpaceRoot(app, spaceId);
    if (archived !== (space.archivedAt !== null)) {
      // A Space archive applies whatever the root did since the page read
      // it, so it does not check the root's activity.
      await setConversationArchive(
        app,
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
              userId: viewer.id,
            },
      );
    }
    // A retry after a failed stop finds the Space archived, so it stops
    // what is still running.
    if (archived) {
      await stopArchivedWork(app, root.conversationId, queue);
    }
    return spaceReport(await requireSpace(app, viewer.id, spaceId));
  },
  api: { method: "PATCH", path: "/api/spaces/:spaceId/archive" },
});
