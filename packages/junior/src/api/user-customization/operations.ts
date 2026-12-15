/**
 * Own the operations on the viewer's customization. They answer 404 unless
 * the app enables the `user-customization` experiment.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { isExperimentalFeatureEnabled } from "../../chat/experimental";
import {
  readUserCustomization,
  saveUserCustomization,
} from "../../chat/identities/customization";
import { throwApiError } from "../http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
  writeAnnotations,
} from "../operation";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  USER_CUSTOMIZATION_MAX_CHARS,
  userCustomizationSchema,
  userCustomizationTextSchema,
} from "../schema/user-customization";

const USER_CUSTOMIZATION_TOOL_SOURCE = {
  id: "user-customization",
  description: "Save how replies change for the current user.",
} as const;

function requireExperiment(app: AppContext): void {
  if (!isExperimentalFeatureEnabled(app, "user-customization")) {
    throwApiError(404, "Resource not found.");
  }
}

/** Read the viewer's customization. */
export const getUserCustomizationOperation = defineOperation({
  name: "getUserCustomization",
  description: "Read your saved customization of the agent's replies.",
  input: z.object({}),
  output: userCustomizationSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    requireExperiment(app);
    return {
      customization: (await readUserCustomization(app, viewer.id)) ?? "",
    };
  },
  api: { method: "GET", path: "/api/user-customization" },
});

/** Replace the viewer's customization. */
export const saveUserCustomizationOperation = defineOperation({
  name: "saveUserCustomization",
  description: "Replace your saved customization of the agent's replies.",
  input: userCustomizationSchema,
  output: userCustomizationSchema,
  annotations: writeAnnotations,
  run: async (viewer, { customization }, { app }) => {
    requireExperiment(app);
    if (!(await saveUserCustomization(app, viewer.id, customization))) {
      throwApiError(404, "User not found.");
    }
    return { customization };
  },
  api: { method: "PUT", path: "/api/user-customization" },
  agent: {
    exposure: "deferred",
    source: USER_CUSTOMIZATION_TOOL_SOURCE,
    approvalMode: "review",
    description: `Replace the current user's saved customization: short text that changes how you reply to them in every conversation, such as "keep replies short". Use it only when the user's latest message asks to change it. Pass the complete new text, including any saved text from \`<user-customization>\` to keep. Pass an empty string to clear it. Maximum ${USER_CUSTOMIZATION_MAX_CHARS} characters.`,
    viewer: async (context) => {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so customization cannot be saved. No change to the call can fix this.",
        );
      }
      return user;
    },
    input: {
      schema: z
        .object({
          customization: userCustomizationTextSchema.describe(
            "The complete new customization text.",
          ),
        })
        .strict(),
      toInput: (input) => input,
    },
    // Only the requester's own replies read their customization.
    guardian: () => ({
      target: { ref: "the requester's customization", audience: "internal" },
    }),
  },
});

/** Every user customization operation. */
export const userCustomizationOperations: readonly SignedInOperation[] = [
  getUserCustomizationOperation,
  saveUserCustomizationOperation,
];
