import type { PluginToolDefinition } from "@sentry/junior-plugin-api";
import { publishSandboxImages } from "./sandbox-images.js";

export function withGitHubText(
  tools: Record<string, PluginToolDefinition>,
): Record<string, PluginToolDefinition> {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => {
      const execute = tool.execute;
      if (!execute) return [name, tool];
      const wrapped: PluginToolDefinition = {
        ...tool,
        execute: async (input, options, ctx) =>
          await execute.call(
            tool,
            await publishSandboxImages(
              ctx,
              await ctx.users.replaceSlackMentions(input, "github"),
            ),
            options,
            ctx,
          ),
      };
      return [name, wrapped];
    }),
  );
}
