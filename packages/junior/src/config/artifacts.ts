// The artifacts group: where Junior serves artifacts and keeps their source.
import * as z from "zod";
import type { Env } from "@/config/fields";

// A DNS name such as `junior-artifacts.dev`. Each artifact gets one label
// under it.
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/** Where Junior serves artifacts. Unset turns artifact hosting off. */
export const artifactsSchema = z
  .strictObject({
    /** Each artifact serves at `<slug>.<domain>`. */
    domain: z
      .string()
      .regex(DOMAIN_RE, "JUNIOR_ARTIFACTS_DOMAIN must be a DNS name")
      .optional(),
    /**
     * The git repository that holds artifact source, one branch per
     * artifact. Unset leaves hosting on but turns the artifact tools off.
     */
    repository: z
      .url({
        protocol: /^https$/,
        error: "JUNIOR_ARTIFACTS_REPOSITORY must be an https git URL",
      })
      .optional(),
  })
  .prefault({});

/** Read the artifacts group from env. */
export function readArtifactsEnv(env: Env) {
  return {
    domain: env["JUNIOR_ARTIFACTS_DOMAIN"]?.trim().toLowerCase() || undefined,
    repository: env["JUNIOR_ARTIFACTS_REPOSITORY"]?.trim() || undefined,
  };
}
