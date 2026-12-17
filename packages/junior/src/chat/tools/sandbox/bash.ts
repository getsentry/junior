import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";

export const bashToolDefinition = zodToolDefinition({
  annotations: {
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description:
    "Run a bash command inside the isolated sandbox workspace. Use this for repository inspection/execution tasks that need shell access. Do not use for network-sensitive or destructive actions unless explicitly required.",
  inputSchema: z.object({
    command: z
      .string()
      .min(1)
      .describe("Bash command to run inside the sandbox."),
    cwd: z
      .string()
      .min(1)
      .describe("Optional working directory for this command only.")
      .optional(),
    timeout_ms: z.coerce
      .number()
      .int()
      .min(1000)
      .describe(
        "Optional command timeout in milliseconds. Use for commands that may hang.",
      )
      .optional(),
    allow_wait: z
      .boolean()
      .describe(
        "Set true to run a command that waits, such as a sleep over 30 seconds or a polling loop. Without it, such a command is refused. Set it only when no Watch or timer fits.",
      )
      .optional(),
  }),
  outputSchema: juniorToolOutputSchema,
});

export function createBashTool() {
  return zodTool({
    ...bashToolDefinition,
    execute: async () => {
      throw new Error("bash can only run when sandbox execution is enabled.");
    },
  });
}
