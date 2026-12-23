import * as z from "zod";
import { defineOperation, readAnnotations } from "@/operations/operation";
import { listSignInRequests } from "../sign-in-requests";
import { signInRequestListSchema } from "../schema/sign-in-request";

export const listSignInRequestsOperation = defineOperation({
  name: "listSignInRequests",
  description: "List the sign-ins that your waiting requests need.",
  input: z.object({}),
  output: signInRequestListSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => ({
    signInRequests: await listSignInRequests(app, viewer),
  }),
  api: { method: "GET", path: "/api/sign-in-requests" },
});
