import type {
  ActionDescription,
  AnyToolDefinition,
  ToolApprovalResolution,
} from "@/chat/tool-support/definition";
import type { ToolActionProposal } from "@/chat/guardian/proposal";

export function describedProposal(
  described: ActionDescription | undefined,
  tool: AnyToolDefinition,
  input: Record<string, unknown>,
): string | undefined {
  return described?.summary ?? tool.describeProposal?.(input);
}

export function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const half = Math.floor(maxChars / 2);
  return `${text.slice(0, half)}\n[truncated]\n${text.slice(-half)}`;
}

export function proposalTool(
  toolName: string,
  tool: AnyToolDefinition,
  resolved: ToolApprovalResolution | undefined,
  proposalDescription: string | undefined,
): ToolActionProposal["tool"] {
  const name = resolved?.name ?? toolName;
  const annotations = resolved?.serverHints ?? tool.annotations;
  const catalogSource = resolved?.source ?? tool.source;
  return {
    ...(annotations ? { annotations } : undefined),
    description: resolved?.description ?? tool.description,
    ...(name !== toolName ? { dispatcherName: toolName } : undefined),
    ...(tool.identity ? { identity: tool.identity } : undefined),
    name,
    ...(proposalDescription ? { proposalDescription } : undefined),
    ...(catalogSource ? { catalogSource } : undefined),
  };
}
