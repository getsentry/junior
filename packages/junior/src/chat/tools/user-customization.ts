import * as z from "zod";
import {
  USER_CUSTOMIZATION_MAX_CHARS,
  userCustomizationTextSchema,
} from "@/api/schema/user-customization";
import { saveUserCustomization } from "@/chat/identities/customization";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

const USER_CUSTOMIZATION_TOOL_SOURCE = {
  id: "user-customization",
  description: "Save how replies change for the current user.",
} as const;

export const updateUserCustomizationToolDefinition = zodToolDefinition({
  exposure: "deferred",
  source: USER_CUSTOMIZATION_TOOL_SOURCE,
  executionMode: "sequential",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  // Only the requester's own replies read their customization.
  guardian: () => ({
    target: { ref: "the requester's customization", audience: "internal" },
  }),
  approvalMode: "review",
  description: `Replace the current user's saved customization: short text that changes how you reply to them in every conversation, such as "keep replies short". Use it only when the user's latest message asks to change it. Pass the complete new text, including any saved text from \`<user-customization>\` to keep. Pass an empty string to clear it. Maximum ${USER_CUSTOMIZATION_MAX_CHARS} characters.`,
  inputSchema: z
    .object({
      customization: userCustomizationTextSchema.describe(
        "The complete new customization text.",
      ),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema.extend({
    customization: z.string(),
  }),
});

/**
 * Build the tool that saves the current user's customization. The registry
 * offers it when the app enables `user-customization`, and never to an Agent
 * invocation, because an agent wrote its input.
 */
export function createUpdateUserCustomizationTool(context: ToolRuntimeContext) {
  return zodTool({
    ...updateUserCustomizationToolDefinition,
    async execute(input) {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so customization cannot be saved. No change to the call can fix this.",
        );
      }
      if (
        !(await saveUserCustomization(
          context.app,
          user.id,
          input.customization,
        ))
      ) {
        throw new Error("User customization target user was not found.");
      }
      return { customization: input.customization };
    },
  });
}
