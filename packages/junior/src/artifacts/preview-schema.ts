/** The REST shapes of the dev preview operations, which the dashboard reads. */
import * as z from "zod";

/**
 * The state of an artifact's dev preview. `starting`: its dev server or a
 * reopen in a new sandbox starts. `stopped`: its dev server or sandbox
 * stopped. `unavailable`: the reopen failed, so only the agent can open it.
 */
export const artifactPreviewStatusSchema = z.object({
  status: z.enum(["running", "starting", "stopped", "unavailable"]),
});

/**
 * The result of a start. `starting`: poll the status until it runs.
 * `unavailable`: only the agent can open it, as on an install without
 * artifact tools.
 */
export const artifactPreviewStartSchema = z.object({
  status: z.enum(["running", "starting", "unavailable"]),
});
