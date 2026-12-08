import { defineOperation, readAnnotations } from "@/api/operation";
import { requireSpace, spaceReport } from "../access";
import { spaceParamsSchema, spaceSchema } from "../schema/space";

/** Read one Space that the viewer can see. */
export const getSpaceOperation = defineOperation({
  name: "getSpace",
  description: "Read one space that you can see.",
  input: spaceParamsSchema,
  output: spaceSchema,
  annotations: readAnnotations,
  run: async (viewer, { spaceId }, { app }) =>
    spaceReport(await requireSpace(app, viewer.id, spaceId)),
  api: { method: "GET", path: "/api/spaces/:spaceId" },
});
