import { defineOperation, readAnnotations } from "@/operations/operation";
import {
  codePersonReportSchema,
  personCodeQuerySchema,
} from "@/chat/code/schema";
import { personEmailFields } from "../schema/person";
import { readPeopleCode } from "../code";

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
