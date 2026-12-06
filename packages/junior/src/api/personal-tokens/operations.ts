/** Own the operations of the viewer's personal API tokens. */
import * as z from "zod";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  createPersonalTokenBodySchema,
  createdPersonalTokenSchema,
  personalTokenListSchema,
  personalTokenParamsSchema,
  revokePersonalTokenResponseSchema,
} from "../schema/personal-token";
import { previewOriginBelongsTo } from "../../personal-tokens/preview-origins";
import {
  createPersonalToken,
  listPersonalTokens,
  revokePersonalToken,
} from "../../personal-tokens/store";

/** List the viewer's personal API tokens. */
export const listPersonalTokensOperation = defineOperation({
  name: "listPersonalTokens",
  description: "List your personal API tokens.",
  input: z.object({}),
  output: personalTokenListSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: true,
  },
  run: async (viewer, _input, { app }) => ({
    tokens: await listPersonalTokens(app, viewer.email),
  }),
  api: { method: "GET", path: "/api/personal-tokens" },
});

/**
 * Create a personal API token. With `previewOrigin`, it creates the token
 * only when Junior made that Preview for the viewer.
 */
export const createPersonalTokenOperation = defineOperation({
  name: "createPersonalToken",
  description: "Create a personal API token.",
  input: createPersonalTokenBodySchema,
  output: createdPersonalTokenSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (viewer, { name, previewOrigin }, { app }) => {
    if (
      previewOrigin &&
      !(await previewOriginBelongsTo(app, {
        email: viewer.email,
        origin: previewOrigin,
      }))
    ) {
      throwApiError(403, "This Preview was not made for you.");
    }
    return await createPersonalToken(app, { email: viewer.email, name });
  },
  api: { method: "POST", path: "/api/personal-tokens" },
});

/** Revoke one of the viewer's personal API tokens. */
export const revokePersonalTokenOperation = defineOperation({
  name: "revokePersonalToken",
  description: "Revoke one of your personal API tokens.",
  input: personalTokenParamsSchema,
  output: revokePersonalTokenResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (viewer, { id }, { app }) => {
    if (!(await revokePersonalToken(app, { email: viewer.email, id }))) {
      throwApiError(404, "Personal API token not found.");
    }
    return { revoked: true as const };
  },
  api: { method: "DELETE", path: "/api/personal-tokens/:id" },
});

/** Every personal API token operation. */
export const personalTokenOperations: readonly SignedInOperation[] = [
  listPersonalTokensOperation,
  createPersonalTokenOperation,
  revokePersonalTokenOperation,
];
