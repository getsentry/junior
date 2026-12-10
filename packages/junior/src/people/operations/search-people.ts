import {
  readableSlackTeamId,
  readConversationAccessFromSql,
} from "@/conversations/access";
import { defineOperation, readAnnotations } from "@/api/operation";
import {
  peopleSearchQuerySchema,
  peopleSearchReportSchema,
} from "../schema/person";
import { readPeopleSearchFromSql } from "../search.query";

/**
 * Find people that a Message can mention. With `conversationId`, it finds
 * only people in the Slack workspace of that Conversation.
 */
export const searchPeopleOperation = defineOperation({
  name: "searchPeople",
  description: "Find people that a message can mention.",
  input: peopleSearchQuerySchema,
  output: peopleSearchReportSchema,
  annotations: readAnnotations,
  run: async (viewer, { conversationId, q }, { app }) => {
    const db = app.sql.db();
    const slackTeamId = conversationId
      ? readableSlackTeamId(
          (
            await readConversationAccessFromSql(db, [conversationId], viewer)
          ).get(conversationId),
        )
      : undefined;
    return { people: await readPeopleSearchFromSql(db, q, slackTeamId) };
  },
  api: { method: "GET", path: "/api/people/search" },
});
