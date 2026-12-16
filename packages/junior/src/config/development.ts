import * as z from "zod";
import type { Env } from "@/config/fields";

export const developmentSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    port: z.string().default("3000"),
  })
  .prefault({});

export function readDevelopmentEnv(
  env: Env,
): z.input<typeof developmentSchema> {
  return {
    enabled: env["NODE_ENV"] === "development",
    port: env["PORT"]?.trim() || undefined,
  };
}
