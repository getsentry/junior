import { defineOperation, readAnnotations } from "@/api/operation";
import { readThreadRollUps } from "@/threads/tree-state";
import { spaceReport } from "../access";
import { spaceListQuerySchema, spaceListSchema } from "../schema/space";
import { listSpaces } from "../store";

export const listSpacesOperation = defineOperation({
  name: "listSpaces",
  description:
    "List the spaces that you are a member of, or with membership=all, every space that you can see.",
  input: spaceListQuerySchema,
  output: spaceListSchema,
  annotations: readAnnotations,
  run: async (viewer, query, { app }) => {
    const spaces = await listSpaces(app, viewer.id, query);
    const trees = await readThreadRollUps(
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
