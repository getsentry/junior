/** The REST shapes of the dev preview operations, which the dashboard reads. */
import * as z from "zod";

/**
 * The state of an artifact's dev preview. `starting`: its dev server runs
 * but does not answer yet. `stopped`: its dev server or sandbox stopped.
 */
export const artifactPreviewStatusSchema = z.object({
  status: z.enum(["running", "starting", "stopped"]),
});

/**
 * The result of a start. `starting`: poll the status until it runs.
 * `unavailable`: only the agent can open it again, such as when its
 * sandbox is gone.
 */
export const artifactPreviewStartSchema = z.object({
  status: z.enum(["running", "starting", "unavailable"]),
});
