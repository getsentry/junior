import { defineOperation, readAnnotations } from "@/operations/operation";
import { requireSpace } from "../access";
import { listSpaceConfiguration } from "@/chat/configuration/space";
import { spaceParamsSchema } from "../schema/space";
import { spaceConfigurationSchema } from "../schema/space-configuration";

export const getSpaceConfigurationOperation = defineOperation({
  name: "getSpaceConfiguration",
  description: "Read the configuration of one space that you can see.",
  input: spaceParamsSchema,
  output: spaceConfigurationSchema,
  annotations: readAnnotations,
  run: async (viewer, { spaceId }, { app }) => {
    await requireSpace(app, viewer.id, spaceId);
    const entries = await listSpaceConfiguration(app, spaceId);
    return {
      entries: entries.map((entry) => ({
        ...entry,
        updatedAt: entry.updatedAt.toISOString(),
      })),
    };
  },
  api: { method: "GET", path: "/api/spaces/:spaceId/configuration" },
});
