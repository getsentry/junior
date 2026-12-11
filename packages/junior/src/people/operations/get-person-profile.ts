import { defineOperation, readAnnotations } from "@/api/operation";
import { actorProfileReportSchema, personParamsSchema } from "../schema/person";
import { readPeopleProfileFromSql } from "../profile.query";

/** Read one person's profile. */
export const getPersonProfileOperation = defineOperation({
  name: "getPersonProfile",
  description: "Read the profile of one person.",
  input: personParamsSchema,
  output: actorProfileReportSchema,
  annotations: readAnnotations,
  run: async (viewer, { email }, { app }) =>
    await readPeopleProfileFromSql(app, app.sql.db(), email, { viewer }),
  api: { method: "GET", path: "/api/people/:email" },
});
