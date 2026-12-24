import type { ToolResultMessage } from "@earendil-works/pi-ai";
import {
  EXECUTE_TOOL_NAME,
  retiredToolText,
} from "@/chat/tool-runtime/catalog-tool-call";
import { SEARCH_TOOLS_NAME } from "@/chat/tool-runtime/catalog-search";
import { CODEMODE_TOOL_NAME } from "@/chat/tool-runtime/codemode-result";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import {
  findToolNameHint,
  renderToolNameHint,
} from "@/chat/tool-support/tool-name-suggestions";

export interface ToolCallRoutes {
  catalogTools: Record<string, AnyToolDefinition>;
  modelToolNames: ReadonlySet<string>;
  scriptTools: Record<string, AnyToolDefinition>;
}

export function missingToolText(
  toolName: string,
  routes: ToolCallRoutes,
): string {
  const retired = retiredToolText(toolName);
  if (retired) return retired;
  const name = `\`${toolName}\``;
  if (Object.hasOwn(routes.catalogTools, toolName)) {
    return `${name} is a catalog tool, not in your tool list. Call ${EXECUTE_TOOL_NAME} with tool_name ${name} and the same arguments.`;
  }
  if (
    Object.hasOwn(routes.scriptTools, toolName) &&
    routes.modelToolNames.has(CODEMODE_TOOL_NAME)
  ) {
    return `${name} is not in your tool list. Call it in a ${CODEMODE_TOOL_NAME} script as \`tools.${toolName}(args)\` with the same arguments.`;
  }
  const hintText = renderToolNameHint(
    findToolNameHint(toolName, routes.catalogTools),
  );
  const next = hintText
    ? `${hintText} Call a tool in your tool list directly, and any other catalog tool through ${EXECUTE_TOOL_NAME}.`
    : `Call ${SEARCH_TOOLS_NAME} to find its exact name.`;
  return `${name} is not a tool. ${next}`;
}

export function isPiMissingToolResult(
  message: Pick<ToolResultMessage, "content" | "isError" | "toolName">,
): boolean {
  const [part, ...rest] = message.content;
  return (
    message.isError &&
    rest.length === 0 &&
    part?.type === "text" &&
    part.text === `Tool ${message.toolName} not found`
  );
}
