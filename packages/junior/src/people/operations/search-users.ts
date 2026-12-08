import { defineOperation, readAnnotations } from "@/api/operation";
import {
  userSearchQuerySchema,
  userSearchReportSchema,
} from "../schema/user-search";
import { searchUsersForViewer } from "../user-search";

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
