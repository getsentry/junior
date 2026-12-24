import { SEARCH_TOOLS_NAME } from "@/chat/tool-support/catalog-search";
import { parseMcpProviderFromToolName } from "@/chat/mcp/tool-name";
import {
  CALL_MCP_TOOL_NAME,
  EXECUTE_TOOL_NAME,
} from "@/chat/tool-support/catalog-tool-call";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";

function executeToolRedirect(
  input: unknown,
  scriptTools: Record<string, AnyToolDefinition>,
): string {
  const toolName =
    input !== null && typeof input === "object" && "tool_name" in input
      ? input.tool_name
      : undefined;
  if (typeof toolName !== "string" || toolName.length === 0) {
    return `${EXECUTE_TOOL_NAME} does not run in a script. Call tools.<tool_name>(arguments) directly.`;
  }
  if (Object.hasOwn(scriptTools, toolName)) {
    return `${EXECUTE_TOOL_NAME} does not run in a script. Call tools.${toolName}(arguments) directly, with only the object from the ${EXECUTE_TOOL_NAME} arguments field.`;
  }
  if (
    Object.hasOwn(scriptTools, CALL_MCP_TOOL_NAME) &&
    parseMcpProviderFromToolName(toolName)
  ) {
    return `${EXECUTE_TOOL_NAME} does not run in a script. Call tools.${CALL_MCP_TOOL_NAME}(input) with the same input.`;
  }
  return `${EXECUTE_TOOL_NAME} does not run in a script, and ${toolName} is not a script tool. Call ${toolName} outside the script.`;
}

export function scriptRedirect(
  toolName: string,
  input: unknown,
  scriptTools: Record<string, AnyToolDefinition>,
): string {
  switch (toolName) {
    case EXECUTE_TOOL_NAME:
      return executeToolRedirect(input, scriptTools);
    case SEARCH_TOOLS_NAME:
      return `${SEARCH_TOOLS_NAME} does not run in a script. Call it directly before the script, then call each result as tools.<tool_name>(args).`;
    default:
      return `${toolName} does not run in a script. Call it directly, outside the script.`;
  }
}

export function redirectDeclarations(
  modelOnlyTools: readonly string[],
  scriptTools: Record<string, AnyToolDefinition>,
): Array<{ name: string; description: string }> {
  return modelOnlyTools.map((name) => ({
    name,
    description: scriptRedirect(name, undefined, scriptTools),
  }));
}
