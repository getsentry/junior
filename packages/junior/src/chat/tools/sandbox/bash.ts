import * as z from "zod";
import { DEFAULT_BASH_COMMAND_TIMEOUT_MS } from "@/chat/sandbox/tool-executors";
import { BASH_RESULT_MAX_CHARS } from "@/chat/tool-support/result-cap";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";

export const bashToolDefinition = zodToolDefinition({
  annotations: {
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
    readOnlyHint: false,
  },
  description: `Run a bash script in the sandbox workspace. Put steps that need no judgment between them in one script, such as several reads, a search and the reads it selects, or edits and their check. Print only the lines you need: a result over ${BASH_RESULT_MAX_CHARS.toLocaleString("en-US")} characters is cut in the middle, and the full text is saved to a file. Do not use for network-sensitive or destructive actions unless explicitly required.`,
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
        `Timeout in milliseconds, default ${DEFAULT_BASH_COMMAND_TIMEOUT_MS / 60_000} minutes. Raise it to run a long command, such as tests, in the foreground: a later call cannot wait on a background process.`,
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
