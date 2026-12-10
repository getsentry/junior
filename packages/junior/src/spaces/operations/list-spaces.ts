import { defineOperation, readAnnotations } from "@/api/operation";
import { readConversationRollUps } from "@/conversations/tree-state";
import { spaceReport } from "../access";
import { spaceListQuerySchema, spaceListSchema } from "../schema/space";
import { listSpaces } from "../store";

/** List the viewer's Spaces, or every Space that they can see. */
export const listSpacesOperation = defineOperation({
  name: "listSpaces",
  description:
    "List the spaces that you are a member of, or with membership=all, every space that you can see.",
  input: spaceListQuerySchema,
  output: spaceListSchema,
  annotations: readAnnotations,
  run: async (viewer, query, { app }) => {
    const spaces = await listSpaces(app, viewer.id, query);
    // A Space shows the roll-up of its root's tree.
    const trees = await readConversationRollUps(
      app.sql.db(),
      spaces.map((space) => space.rootConversationId),
    );
    return {
      spaces: spaces.map((space) => ({
        ...spaceReport(space),
        treeState: trees.get(space.rootConversationId),
      })),
    };
  },
  api: { method: "GET", path: "/api/spaces" },
});
