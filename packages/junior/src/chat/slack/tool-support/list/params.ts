import * as z from "zod";

export const slackListIdParam = z.string().min(1).describe("Slack list ID.");

export const slackListItemIdParam = z
  .string()
  .min(1)
  .describe("Slack list item ID.");
