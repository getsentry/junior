import * as z from "zod";

export const VERSIONS_THREAD_LIMIT = 50;

export const versionsQuerySchema = z
  .object({
    threadIds: z
      .string()
      .default("")
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(z.string().min(1).max(200)).max(VERSIONS_THREAD_LIMIT)),
  })
  .strict();

export const versionsSchema = z
  .object({
    threadDetails: z.record(z.string(), z.string().min(1)),
    threads: z.string().min(1),
    inboxItems: z.string().min(1),
    spend: z.string().min(1),
  })
  .strict();

export type Versions = z.output<typeof versionsSchema>;
