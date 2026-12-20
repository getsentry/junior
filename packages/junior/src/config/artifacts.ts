import * as z from "zod";
import type { Env } from "@/config/fields";

const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

export const artifactsSchema = z
  .strictObject({
    domain: z
      .string()
      .regex(DOMAIN_RE, "JUNIOR_ARTIFACTS_DOMAIN must be a DNS name")
      .optional(),
    repository: z
      .url({
        protocol: /^https$/,
        error: "JUNIOR_ARTIFACTS_REPOSITORY must be an https git URL",
      })
      .optional(),
  })
  .prefault({});

export function readArtifactsEnv(env: Env) {
  return {
    domain: env["JUNIOR_ARTIFACTS_DOMAIN"]?.trim().toLowerCase() || undefined,
    repository: env["JUNIOR_ARTIFACTS_REPOSITORY"]?.trim() || undefined,
  };
}
