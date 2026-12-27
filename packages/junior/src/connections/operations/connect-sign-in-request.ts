import { throwApiError } from "@/operations/http";
import { defineOperation } from "@/operations/operation";
import { startConnectionResponseSchema } from "../schema/connection";
import { connectSignInRequestParamsSchema } from "../schema/sign-in-request";
import { connectSignInRequest } from "../sign-in-requests";

export const connectSignInRequestOperation = defineOperation({
  name: "connectSignInRequest",
  description: "Start the sign-in that one of your waiting requests needs.",
  input: connectSignInRequestParamsSchema,
  output: startConnectionResponseSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (viewer, key, { app }) => {
    const result = await connectSignInRequest(app, viewer, key);
    if (!result) throwApiError(404, "Sign-in request not found.");
    if (!result.ok) throwApiError(503, result.error);
    return { authorizationUrl: result.authorizationUrl };
  },
  api: {
    method: "POST",
    path: "/api/sign-in-requests/:turnId/:kind/:provider",
  },
});
