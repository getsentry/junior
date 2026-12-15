import path from "node:path";
import * as z from "zod";
import type { Env } from "@/config/fields";

export const skillsSchema = z
  .strictObject({
    dirs: z.array(z.string()).default([]),
  })
  .prefault({});

export function readSkillsEnv(env: Env): z.input<typeof skillsSchema> {
  return { dirs: env["SKILL_DIRS"]?.split(path.delimiter).filter(Boolean) };
}
