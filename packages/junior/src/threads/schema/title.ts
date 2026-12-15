import * as z from "zod";

/** Longest Thread title that a rename can save. */
export const THREAD_TITLE_MAX_LENGTH = 200;

/** A Thread title that a caller chooses, at creation or on rename. */
export const threadTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(THREAD_TITLE_MAX_LENGTH);
