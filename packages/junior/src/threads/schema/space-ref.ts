import * as z from "zod";

export const spaceRefSchema = z
  .object({ id: z.string().uuid(), name: z.string().min(1) })
  .strict();

export type SpaceRefReport = z.infer<typeof spaceRefSchema>;
