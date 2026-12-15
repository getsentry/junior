import * as z from "zod";

export const THREAD_TITLE_MAX_LENGTH = 200;

export const threadTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(THREAD_TITLE_MAX_LENGTH);
