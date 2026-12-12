import { Value } from "@sinclair/typebox/value";
import * as z from "zod";
import { nestedArgumentsErrorMap } from "@/chat/tool-support/dispatcher-envelope";
import type { TSchema } from "@sinclair/typebox";
import {
  disabledToolMessage,
  isTypeBoxInputSchema,
  type AnyToolDefinition,
} from "@/chat/tool-support/definition";
import { summarizeInputSchema } from "@/chat/tool-support/schema-summary";
import {
  isToolInputError,
  ToolInputError,
} from "@/chat/tool-support/tool-input-error";
import { parseToolInput } from "@/chat/tool-support/zod-tool";
import {
  findToolNameHint,
  renderToolNameHint,
  ToolNameMissError,
} from "@/chat/tool-support/tool-name-suggestions";

export const EXECUTE_TOOL_NAME = "executeTool";
const MISSING_TOOL_NAME_ERROR = "executeTool requires a catalog tool_name";

/** Input envelope of `executeTool`, which the dispatcher parses before it runs the catalog tool. */
export const executeToolInputSchema = z
  .object(
    {
      tool_name: z
        .string({ error: MISSING_TOOL_NAME_ERROR })
        .min(1, { error: MISSING_TOOL_NAME_ERROR })
        .describe(
          "Exact catalog tool_name, from searchTools or as named by a skill, tool result, or error.",
        ),
      arguments: z
        .record(z.string(), z.unknown(), {
          error: "executeTool arguments must be an object when provided",
        })
        .describe(
          'Arguments matching the selected catalog tool schema, for example { "query": "..." }.',
        )
        .optional(),
      // `intent` keeps one envelope with callMcpTool. Catalog tool auth
      // prompts use the user's message as the reason, so it is dropped.
      intent: z
        .string()
        .min(1)
        .describe(
          "Optional short purpose of this call. It is not passed to the catalog tool.",
        )
        .optional(),
    },
    { error: nestedArgumentsErrorMap(EXECUTE_TOOL_NAME) },
  )
  .strict();

const catalogCallSchema = z.object({
  tool_name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

/** The tool that a call runs: an `executeTool` call runs its catalog tool. */
export function toolInvocation(
  name: string,
  args: Record<string, unknown>,
): { toolName: string; params: Record<string, unknown> } {
  const catalog =
    name === EXECUTE_TOOL_NAME ? catalogCallSchema.safeParse(args) : undefined;
  return catalog?.success
    ? { toolName: catalog.data.tool_name, params: catalog.data.arguments }
    : { toolName: name, params: args };
}

export interface CatalogToolCall {
  arguments: Record<string, unknown>;
  definition: AnyToolDefinition;
  toolName: string;
}

function schemaErrorText(schema: TSchema, value: unknown): string {
  const firstError = [...Value.Errors(schema, value)][0];
  if (!firstError) {
    return "invalid arguments";
  }
  return `${firstError.path || "/"} ${firstError.message}`;
}

// A dispatched call's model may not have seen the tool's schema, so a
// mismatch names every param: the summary that searchTools shows.
function schemaMismatchError(
  message: string,
  definition: AnyToolDefinition,
  cause?: unknown,
): ToolInputError {
  return new ToolInputError(
    `${message.replace(/\.$/, "")}. Expected arguments: ${summarizeInputSchema(definition.inputSchema)}`,
    { cause, reason: "schema_mismatch" },
  );
}

// Whether a throw from `prepareArguments` is the schema parse failure that
// `zodTool` and `definePluginTool` throw. Zod's `instanceof` also matches an
// error from another copy of Zod, such as the plugin API's.
function isSchemaParseError(error: unknown): error is Error {
  return (
    isToolInputError(error) &&
    error instanceof Error &&
    error.cause instanceof z.ZodError
  );
}

/** Parse an executeTool envelope and resolve the catalog tool that it names. */
export function resolveCatalogToolCall(
  input: unknown,
  catalogTools: Record<string, AnyToolDefinition>,
): CatalogToolCall {
  const { tool_name: toolName, arguments: args = {} } = parseToolInput(
    executeToolInputSchema,
    input,
  );
  const definition = catalogTools[toolName];
  if (!definition) {
    // Say the next call, not only the rule: a model that gets only "Did you
    // mean" can give up instead of calling again with the suggested name.
    const hint = findToolNameHint(toolName, catalogTools);
    const hintText = renderToolNameHint(hint);
    const next = hintText
      ? `${hintText} Call executeTool again with the exact name as tool_name.`
      : "Call searchTools to find its exact name.";
    throw new ToolNameMissError(
      `\`${toolName}\` is not a catalog tool. ${next}`,
      hint,
    );
  }
  return { arguments: args, definition, toolName };
}

/**
 * Apply a tool's own argument preparation and schema boundary to a call that
 * a dispatcher (`executeTool` or a Code Mode script) makes for the model.
 */
export function prepareCatalogToolCall(
  call: CatalogToolCall,
  dispatcherName = "executeTool",
): CatalogToolCall {
  // A disabled tool's call fails before its arguments are checked.
  if (call.definition.disabledReason) {
    throw new ToolInputError(
      disabledToolMessage(call.toolName, call.definition.disabledReason),
    );
  }
  let prepared: unknown;
  try {
    prepared = call.definition.prepareArguments
      ? call.definition.prepareArguments(call.arguments)
      : call.arguments;
  } catch (error) {
    if (isSchemaParseError(error)) {
      throw schemaMismatchError(error.message, call.definition, error);
    }
    throw error;
  }
  if (
    isTypeBoxInputSchema(call.definition.inputSchema) &&
    !Value.Check(call.definition.inputSchema, prepared)
  ) {
    throw schemaMismatchError(
      `${dispatcherName} arguments do not match schema for ${call.toolName}: ${schemaErrorText(call.definition.inputSchema, prepared)}`,
      call.definition,
    );
  }
  if (!prepared || typeof prepared !== "object" || Array.isArray(prepared)) {
    throw new ToolInputError(
      `${dispatcherName} arguments must prepare to an object for ${call.toolName}. Pass arguments as a JSON object.`,
    );
  }
  return {
    arguments: prepared as Record<string, unknown>,
    definition: call.definition,
    toolName: call.toolName,
  };
}
