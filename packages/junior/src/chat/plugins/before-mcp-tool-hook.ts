import type { AppContext } from "@/app/context-types";
import type {
  PluginRegistration,
  PluginWorkOwner,
} from "@sentry/junior-plugin-api";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import {
  basePluginContext,
  withPluginHookSpan,
} from "@/chat/plugins/hook-context";

export interface BeforeMcpToolHookInput {
  arguments: Record<string, unknown>;
  threadId?: string | undefined;
  provider: string;
  toolName: string;
}

export async function runBeforeMcpToolHook(
  app: Pick<AppContext, "config" | "sql" | "state">,
  args: {
    agentName: string;
    plugins: readonly PluginRegistration[];
    resolveWorkOwner: () => Promise<PluginWorkOwner | undefined>;
    tool: BeforeMcpToolHookInput;
  },
): Promise<Record<string, unknown>> {
  const { tool } = args;
  const plugin = args.plugins.find(
    (candidate) => candidate.manifest.name === tool.provider,
  );
  const hook = plugin?.hooks?.beforeMcpTool;
  if (!plugin || !hook) return tool.arguments;
  const threadUrl = tool.threadId && getDashboardThreadLink(app, tool.threadId);
  const replaced = await withPluginHookSpan(
    plugin.manifest.name,
    "beforeMcpTool",
    async () =>
      await hook({
        ...basePluginContext(app, plugin),
        agentName: args.agentName,
        ...(threadUrl ? { threadLink: { url: threadUrl } } : undefined),
        resolveWorkOwner: args.resolveWorkOwner,
        tool: { arguments: tool.arguments, name: tool.toolName },
      }),
  );
  return replaced ?? tool.arguments;
}
