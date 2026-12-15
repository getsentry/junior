import { defineOperation, writeAnnotations } from "@/api/operation";
import { setThreadArchive, stopArchivedWork } from "@/threads/archive";
import { requireMemberSpace, requireSpace, spaceReport } from "../access";
import { getSpaceRoot } from "../root";
import {
  archiveSpaceBodySchema,
  spaceIdFields,
  spaceSchema,
} from "../schema/space";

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
      await setThreadArchive(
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
    if (archived) {
      await stopArchivedWork(app, root.conversationId, queue);
    }
    return spaceReport(await requireSpace(app, viewer.id, spaceId));
  },
  api: { method: "PATCH", path: "/api/spaces/:spaceId/archive" },
});
