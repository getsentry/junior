import { defineOperation, writeAnnotations } from "@/api/operation";
import { spaceReport } from "../access";
import { createSpaceBodySchema, spaceSchema } from "../schema/space";
import { createSpace } from "../store";

/** Create a Space with the viewer as its first member. */
export const createSpaceOperation = defineOperation({
  name: "createSpace",
  description: "Create a space, with you as its first member.",
  input: createSpaceBodySchema,
  output: spaceSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, body, { app }) =>
    spaceReport(
      await createSpace(app, {
        creator: viewer,
        name: body.name,
        instructions: body.instructions ?? null,
        visibility: body.visibility,
        rootKind: body.rootKind,
      }),
    ),
  api: { method: "POST", path: "/api/spaces", status: 201 },
});
