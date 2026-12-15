import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AgentStep } from "./ai-gateway";

export const LEDGER_WRITE = "ledger_write";

export const writeEntries = (...entries: string[]): AgentStep => ({
  text: "",
  toolCalls: entries.map((entry) => ({
    name: LEDGER_WRITE,
    arguments: { entry },
  })),
});

export function ledgerPlugin(onWrite?: (entry: string) => void) {
  const written: string[] = [];
  const plugin = defineJuniorPlugin({
    manifest: {
      name: "ledger",
      displayName: "Ledger",
      description: "Ledger test tools",
    },
    hooks: {
      tools: () => ({
        write: definePluginTool({
          exposure: "direct",
          annotations: {
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            readOnlyHint: false,
          },
          outputSchema: pluginToolOutputSchema,
          description: "Write an entry to the team ledger.",
          inputSchema: z.object({ entry: z.string() }),
          execute: (input) => {
            written.push(input.entry);
            onWrite?.(input.entry);
            return { written: input.entry };
          },
        }),
      }),
    },
  });
  return { plugin, written };
}
