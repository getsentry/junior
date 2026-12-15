import * as z from "zod";

export const apiErrorSchema = z.object({ error: z.string().min(1) }).strict();

export type ApiError = z.infer<typeof apiErrorSchema>;

export const CONTENT_VERSION_HEADER = "x-junior-content-version";
