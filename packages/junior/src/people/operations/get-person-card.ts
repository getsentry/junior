import { defineOperation, readAnnotations } from "@/operations/operation";
import { personCardReportSchema, personParamsSchema } from "../schema/person";
import { readPersonCard } from "../card";

export const getPersonCardOperation = defineOperation({
  name: "getPersonCard",
  description:
    "Read the card of one person: who they are, their recent merged code changes, and their recent activity.",
  input: personParamsSchema,
  output: personCardReportSchema,
  annotations: readAnnotations,
  run: async (viewer, { email }, { app }) =>
    await readPersonCard(app, app.sql.db(), app.state, email, viewer),
  api: {
    method: "GET",
    path: "/api/people/:email/card",
    headers: {
      "cache-control": "private, max-age=60",
      vary: "Authorization, Cookie",
    },
  },
});
