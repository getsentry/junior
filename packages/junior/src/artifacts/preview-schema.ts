import * as z from "zod";

export const artifactPreviewStatusSchema = z.object({
  status: z.enum(["running", "starting", "stopped"]),
});

export const artifactPreviewStartSchema = z.object({
  status: z.enum(["running", "starting", "unavailable"]),
});
