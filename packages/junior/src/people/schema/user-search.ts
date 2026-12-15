import * as z from "zod";

export const USER_SEARCH_DEFAULT_LIMIT = 10;
export const USER_SEARCH_MAX_LIMIT = 25;

export const userSearchQuerySchema = z
  .object({
    threadId: z.string().min(1).max(500),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(USER_SEARCH_MAX_LIMIT)
      .default(USER_SEARCH_DEFAULT_LIMIT),
    q: z.string().trim().min(1).max(100),
  })
  .strict();

export const userSearchResultSchema = z
  .object({
    avatarUrl: z.string().optional(),
    email: z.string().min(1),
    fullName: z.string().optional(),
    isMember: z.literal(true).optional(),
    slackUserName: z.string().optional(),
    userId: z.string().min(1),
  })
  .strict();

export const userSearchReportSchema = z
  .object({ users: z.array(userSearchResultSchema) })
  .strict();

export type UserSearchQuery = z.output<typeof userSearchQuerySchema>;
export type UserSearchResult = z.infer<typeof userSearchResultSchema>;
export type UserSearchReport = z.infer<typeof userSearchReportSchema>;
