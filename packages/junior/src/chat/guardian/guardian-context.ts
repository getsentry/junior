import {
  LINE_BREAK,
  type GuardianFactsContext,
  type PluginGuardianCall,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { mapBounded } from "@/fan-out";

const MAX_CONTEXT_LINES = 40;
const MAX_CONTEXT_CHARS = 4_000;
const MAX_LINE_CHARS = 300;

export async function pluginGuardianContext(args: {
  plugins: readonly PluginRegistration[];
  call: PluginGuardianCall;
  ctxFor(plugin: string): GuardianFactsContext;
}): Promise<string[]> {
  const answers = await mapBounded(args.plugins, async (plugin) => {
    const context = plugin.hooks?.guardian?.context;
    if (!context) return [];
    const ctx = args.ctxFor(plugin.manifest.name);
    const lines = [
      ...(await context(undefined, ctx)),
      ...(await context(args.call, ctx)),
    ];
    return lines.map(
      (line) =>
        `[${plugin.manifest.name}] ${line.split(LINE_BREAK).join(" ").replace(/\s+/g, " ").trim().slice(0, MAX_LINE_CHARS)}`,
    );
  });
  const kept: string[] = [];
  let chars = 0;
  for (const line of answers.flat()) {
    if (
      kept.length >= MAX_CONTEXT_LINES ||
      chars + line.length > MAX_CONTEXT_CHARS
    ) {
      break;
    }
    kept.push(line);
    chars += line.length;
  }
  return kept;
}
