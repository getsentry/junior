import {
  PARAMS_PREVIEW_HINT,
  SEARCH_TOOLS_NAME,
  summarizeModelVisibleDescription,
} from "@/chat/tool-runtime/catalog-search";
import { CALL_MCP_TOOL_NAME } from "@/chat/mcp/tool-name";
import { EXECUTE_TOOL_NAME } from "@/chat/tool-runtime/catalog-tool-call";
import {
  renderToolSignature,
  type CodemodeJsonSchema,
} from "@earendil-works/pi-codemode";
import { effectiveToolExposure } from "@/chat/tool-exposure";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { estimateTextTokens } from "@/chat/pi/token-estimate";

const DECLARATION_BUDGET_TOKENS = 3_500;

const ENVELOPE_FIELDS = new Set<string>(juniorToolOutputSchema.keyof().options);

function scriptOutputSchema(
  schema: AnyToolDefinition["outputSchema"],
): CodemodeJsonSchema | undefined {
  const { properties, required, ...rest } = (schema ?? {}) as {
    properties?: Record<string, unknown>;
    required?: string[];
    additionalProperties?: unknown;
  };
  if (!properties) {
    return schema;
  }
  const own = Object.entries(properties).filter(
    ([field]) => !ENVELOPE_FIELDS.has(field),
  );
  if (own.length === 0) {
    return undefined;
  }
  const { additionalProperties: _additional, ...objectSchema } = rest;
  return {
    ...objectSchema,
    properties: Object.fromEntries(own),
    ...(required
      ? { required: required.filter((field) => !ENVELOPE_FIELDS.has(field)) }
      : undefined),
  };
}

function renderDeclaration(name: string, tool: AnyToolDefinition): string {
  const description = summarizeModelVisibleDescription(
    tool.description,
  ).replace(/\*\//g, "*\\/");
  const outputSchema = scriptOutputSchema(tool.outputSchema);
  const signature = renderToolSignature({
    name,
    inputSchema: tool.inputSchema,
    ...(outputSchema ? { outputSchema } : undefined),
  }).trim();
  return `  /** ${description} */\n  ${signature.replace(/\n/g, "\n  ")}`;
}

export function renderScriptTools(
  tools: Record<string, AnyToolDefinition>,
): string {
  const directNames = Object.entries(tools)
    .filter(([, tool]) => effectiveToolExposure(tool) === "direct")
    .map(([name]) => name)
    .sort((a, b) => a.localeCompare(b));
  const entries = Object.entries(tools)
    .filter(([, tool]) => effectiveToolExposure(tool) !== "direct")
    .map(([name, tool]) => {
      const text = renderDeclaration(name, tool);
      return {
        cost: estimateTextTokens(text),
        name,
        scriptOnly: effectiveToolExposure(tool) === "codemode",
        text,
      };
    })
    .sort(
      (a, b) =>
        Number(b.scriptOnly) - Number(a.scriptOnly) ||
        a.cost - b.cost ||
        a.name.localeCompare(b.name),
    );
  let remaining = DECLARATION_BUDGET_TOKENS;
  const shown: typeof entries = [];
  for (const entry of entries) {
    if (entry.cost > remaining) {
      continue;
    }
    remaining -= entry.cost;
    shown.push(entry);
  }
  shown.sort((a, b) => a.name.localeCompare(b.name));
  const omitted = entries.length - shown.length;
  return [
    ...(directNames.length > 0
      ? [
          `These tools from your tool list can also be called as \`tools.<name>(args)\`, with the same input: ${directNames.join(", ")}.`,
        ]
      : []),
    ...(shown.length > 0
      ? ["declare const tools: {", ...shown.map((entry) => entry.text), "};"]
      : []),
    ...(omitted > 0
      ? [
          `${omitted} more tools are not declared here. To find one, call ${SEARCH_TOOLS_NAME}, directly or as \`tools.${SEARCH_TOOLS_NAME}(args)\`. Then call each result as \`tools.<tool_name>(args)\`, with its input_schema. ${PARAMS_PREVIEW_HINT} A script cannot call ${EXECUTE_TOOL_NAME}.`,
        ]
      : []),
    ...(Object.hasOwn(tools, CALL_MCP_TOOL_NAME)
      ? [
          "Call an MCP tool as `tools.callMcpTool({ tool_name, arguments })`. Its `result` field holds the structured content of the MCP tool, or its text. `tools.mcp__<provider>__<tool>` does not exist.",
        ]
      : []),
  ].join("\n");
}
