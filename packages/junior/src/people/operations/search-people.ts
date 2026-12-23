import { readableSlackTeamId, readThreadAccessFromSql } from "@/threads/access";
import { defineOperation, readAnnotations } from "@/operations/operation";
import {
  peopleSearchQuerySchema,
  peopleSearchReportSchema,
} from "../schema/person";
import { readPeopleSearchFromSql } from "../search.query";

export const searchPeopleOperation = defineOperation({
  name: "searchPeople",
  description: "Find people that a message can mention.",
  input: peopleSearchQuerySchema,
  output: peopleSearchReportSchema,
  annotations: readAnnotations,
  run: async (viewer, { threadId, q }, { app }) => {
    const db = app.sql.db();
    const slackTeamId = threadId
      ? readableSlackTeamId(
          (await readThreadAccessFromSql(db, [threadId], viewer)).get(threadId),
        )
      : undefined;
    return { people: await readPeopleSearchFromSql(db, q, slackTeamId) };
  },
  api: { method: "GET", path: "/api/people/search" },
});
