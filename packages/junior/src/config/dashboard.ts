import * as z from "zod";

export const dashboardSchema = z
  .strictObject({
    basePath: z.string().optional(),
    baseURL: z.string().optional(),
    disabled: z.boolean().optional(),
  })
  .optional();
