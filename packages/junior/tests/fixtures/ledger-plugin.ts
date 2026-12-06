// A plugin whose one write tool, which Guardian reviews, records each entry
// that it writes, so a test sees whether a reviewed call ran.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AgentStep } from "./ai-gateway";

/** The model-facing name of the ledger's write tool. */
export const LEDGER_WRITE = "ledger_write";

/** A model step that writes each of `entries` with one call each. */
export const writeEntries = (...entries: string[]): AgentStep => ({
  text: "",
  toolCalls: entries.map((entry) => ({
    name: LEDGER_WRITE,
    arguments: { entry },
  })),
});

/**
 * A ledger plugin and the entries that its tool wrote, oldest first.
 * `onWrite` runs in the tool, after it records the entry.
 */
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
