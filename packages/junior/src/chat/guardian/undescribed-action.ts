import type { ToolActionReviewContext } from "@/chat/guardian/gate";
import {
  actionFromGuardian,
  guardianContext,
} from "@/chat/guardian/call-facts";
import { mapBounded } from "@/chat/fan-out";
import { mcpCallGuardian } from "@/chat/plugins/mcp-call-guardian";
import type {
  ActionDescription,
  ToolApprovalResolution,
} from "@/chat/tool-support/definition";

/**
 * The action of a tool that has no `guardian` of its own: no target. An MCP
 * call is the exception when its plugin says what the call touches
 * (`mcpCallGuardian`), and a shell command when a plugin's `guardian.shell`
 * hook proves what it does: the first answer in plugin order. Without a
 * target, the audience counts as `world`.
 */
export async function undescribedAction(
  toolName: string,
  resolved: ToolApprovalResolution | undefined,
  input: Record<string, unknown>,
  context: Pick<ToolActionReviewContext, "app" | "conversationIds" | "plugins">,
): Promise<ActionDescription> {
  const command = input["command"];
  if (toolName === "bash" && typeof command === "string") {
    const answers = await mapBounded(
      context.plugins.registrations,
      async (plugin) =>
        plugin.hooks?.guardian?.shell?.(
          command,
          guardianContext(context.app, {
            plugin: plugin.manifest.name,
            conversationIds: context.conversationIds,
          }),
        ),
    );
    const result = answers.find((answer) => answer !== undefined);
    return result ? actionFromGuardian(result) : {};
  }
  const provider =
    toolName === "callMcpTool" ? resolved?.source?.id : undefined;
  return provider
    ? await mcpCallGuardian({
        app: context.app,
        plugins: context.plugins,
        provider,
        toolName: resolved?.name ?? String(input["tool_name"] ?? ""),
        input: input["arguments"],
        conversationIds: context.conversationIds,
      })
    : {};
}
