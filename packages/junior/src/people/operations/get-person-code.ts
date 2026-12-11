import { defineOperation, readAnnotations } from "@/api/operation";
import {
  codePersonReportSchema,
  personCodeQuerySchema,
} from "@/api/schema/code";
import { personEmailFields } from "../schema/person";
import { readPeopleCode } from "../code";

/** Read one person's code changes, one page at a time. */
export const getPersonCodeOperation = defineOperation({
  name: "getPersonCode",
  description: "Read the code changes of one person, one page at a time.",
  input: personCodeQuerySchema.safeExtend(personEmailFields),
  output: codePersonReportSchema,
  annotations: readAnnotations,
  run: async (viewer, { cursor, email }, { app }) =>
    await readPeopleCode(app, app.sql.db(), email, cursor, viewer),
  api: { method: "GET", path: "/api/people/:email/code" },
});
