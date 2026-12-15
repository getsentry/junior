import * as z from "zod";

export const spaceConfigEntrySchema = z
  .object({
    key: z.string().min(1),
    value: z.json(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export const spaceConfigurationSchema = z
  .object({ entries: z.array(spaceConfigEntrySchema) })
  .strict();

export type SpaceConfigurationReport = z.infer<typeof spaceConfigurationSchema>;
