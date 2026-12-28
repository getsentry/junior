import * as z from "zod";
import { defineOperation, readAnnotations } from "@/operations/operation";

export const getCurrentUserOperation = defineOperation({
  name: "getCurrentUser",
  description: "Read your own email and name.",
  input: z.object({}).strict(),
  output: z.object({ email: z.string(), name: z.string().optional() }).strict(),
  annotations: readAnnotations,
  run: async (viewer) => ({
    email: viewer.email,
    ...(viewer.displayName ? { name: viewer.displayName } : undefined),
  }),
  api: { method: "GET", path: "/api/people/me" },
  mcp: { title: "Get current user", scope: "conversations:read" },
});
