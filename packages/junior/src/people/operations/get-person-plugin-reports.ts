import { defineOperation, readAnnotations } from "@/api/operation";
import { personParamsSchema } from "../schema/person";
import { pluginOperationalReportFeedSchema } from "@/reporting-schema";
import { readPeoplePluginReports } from "../plugin-reports";

/** Read the plugin reports about one person that the viewer may read. */
export const getPersonPluginReportsOperation = defineOperation({
  name: "getPersonPluginReports",
  description: "Read the plugin reports about one person.",
  input: personParamsSchema,
  output: pluginOperationalReportFeedSchema,
  annotations: readAnnotations,
  run: async (viewer, { email }, { app }) =>
    await readPeoplePluginReports(app, { email, viewer }),
  api: { method: "GET", path: "/api/people/:email/plugin-reports" },
});
