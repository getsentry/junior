/** Own the People operations. */
import * as z from "zod";
import {
  readableSlackTeamId,
  readConversationAccessFromSql,
} from "../conversations/access";
import { defineOperation, type SignedInOperation } from "../operation";
import { codePersonReportSchema, personCodeQuerySchema } from "../schema/code";
import {
  actorProfileReportSchema,
  peopleSearchQuerySchema,
  peopleSearchReportSchema,
  personCardReportSchema,
  personEmailFields,
  personParamsSchema,
  personalSpendReportSchema,
} from "../schema/person";
import {
  userSearchQuerySchema,
  userSearchReportSchema,
} from "../schema/user-search";
import { pluginOperationalReportFeedSchema } from "../../reporting-schema";
import { readPersonCard } from "./card";
import { readPeopleCode } from "./code";
import { readPeoplePluginReports } from "./plugin-reports";
import { readPeopleProfileFromSql } from "./profile.query";
import { readPeopleSearchFromSql } from "./search.query";
import { readPersonalSpendFromSql } from "./spend.query";
import { searchUsersForViewer } from "./user-search";

const readAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

/** Read what the viewer's Turns cost in the last 7 and 30 days. */
export const getPersonalSpendOperation = defineOperation({
  name: "getPersonalSpend",
  description: "Read what your conversations cost in the last 7 and 30 days.",
  input: z.object({}),
  output: personalSpendReportSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) =>
    await readPersonalSpendFromSql(app.sql.db(), viewer.email),
  api: { method: "GET", path: "/api/people/me/spend" },
});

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

/** Find Users to add to one Space or Conversation: the people picker. */
export const searchUsersOperation = defineOperation({
  name: "searchUsers",
  description: "Find users to add to one conversation.",
  input: userSearchQuerySchema,
  output: userSearchReportSchema,
  annotations: readAnnotations,
  run: async (viewer, query, { app }) => ({
    users: await searchUsersForViewer(app.sql.db(), viewer, query),
  }),
  api: { method: "GET", path: "/api/people/user-search" },
});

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

/**
 * Every People operation. Static paths come before `/:email`, which would
 * also match them.
 */
export const peopleOperations: readonly SignedInOperation[] = [
  getPersonalSpendOperation,
  searchPeopleOperation,
  searchUsersOperation,
  getPersonPluginReportsOperation,
  getPersonCardOperation,
  getPersonCodeOperation,
  getPersonProfileOperation,
];
