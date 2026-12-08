import { defineOperation, readAnnotations } from "@/api/operation";
import { personCardReportSchema, personParamsSchema } from "../schema/person";
import { readPersonCard } from "../card";

/** Read the card that opens on a reference to a person. */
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
    // The card holds what this viewer may read. Only this browser keeps it,
    // as long as the server cache does.
    headers: {
      "cache-control": "private, max-age=60",
      vary: "Authorization, Cookie",
    },
  },
});
