import * as z from "zod";

/** Longest Conversation title that a rename can save. */
export const CONVERSATION_TITLE_MAX_LENGTH = 200;

/** A Conversation title that a caller chooses, at creation or on rename. */
export const conversationTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(CONVERSATION_TITLE_MAX_LENGTH);
