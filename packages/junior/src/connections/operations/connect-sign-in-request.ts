import { throwApiError } from "@/operations/http";
import { defineOperation } from "@/operations/operation";
import { connectSignInRequest, findSignInRequest } from "../sign-in-requests";
import {
  connectSignInRequestResponseSchema,
  signInRequestKeySchema,
} from "../schema/sign-in-request";

export const connectSignInRequestOperation = defineOperation({
  name: "connectSignInRequest",
  description: "Connect the account that one waiting request needs.",
  input: signInRequestKeySchema,
  output: connectSignInRequestResponseSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (viewer, key, { app }) => {
    const wait = await findSignInRequest(app, viewer, key);
    if (!wait) throwApiError(404, "Sign-in request not found.");
    return await connectSignInRequest(app, wait);
  },
  api: {
    method: "POST",
    path: "/api/sign-in-requests/connect",
    jsonBody: true,
  },
});
