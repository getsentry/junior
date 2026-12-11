import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";

// Every Turn of a tree lists one `reportBlocked`, so it covers both reports.
const DESCRIPTION =
  "End this Turn as blocked, not with a final text reply. A child agent's report goes to its parent; an Automation run's blocks the Automation until someone fixes it. Call it when missing access, credentials, input, or a decision stops the task, when a search for the missing part found nothing, when a target no longer exists, or when the instruction cannot be done. Do not call it for a temporary failure or a condition that is not met. Do not guess, mock, or fake results instead.";

const MISSING =
  "What the task needs and who can give it. Add the work you already did, so the parent does not repeat it. For an Automation, one sentence for its creator.";

/** Static definition of `reportBlocked`. */
export function reportBlockedToolDefinition() {
  return zodToolDefinition({
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    description: DESCRIPTION,
    exposure: "modelOnly",
    inputSchema: z
      .object({
        missing: z.string().trim().min(1).describe(MISSING),
      })
      .strict(),
    outputSchema: juniorToolOutputSchema.extend({ missing: z.string() }),
  });
}

/**
 * Create the tool that ends a Turn as blocked. A child agent's report goes to
 * its parent, and an Automation run's blocks the Automation.
 */
export function createReportBlockedTool() {
  return zodTool({
    ...reportBlockedToolDefinition(),
    execute: async (input) => ({ missing: input.missing }),
  });
}
