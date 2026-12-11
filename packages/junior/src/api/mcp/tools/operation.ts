import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import {
  DEPRECATED_OPERATION_NAMES,
  deprecatedInputSchema,
  withDeprecatedInputKeys,
  withDeprecatedConversationKeys,
  missingThreadInputKey,
  withThreadInputKeys,
} from "@/api/deprecated-conversation-keys";
import type { McpOverrides, SignedInOperation } from "../../operation";
import {
  apiToolError,
  mcpToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

/**
 * Register an operation as an MCP tool, with its MCP input and output when
 * it overrides them. A client error from the operation becomes a tool error.
 * MCP output schemas must be objects, so a union output is listed without
 * one. A renamed operation also answers to its old name and input keys
 * until the next release.
 */
export function registerMcpOperationTool(
  server: McpServer,
  operation: SignedInOperation,
  mcp: McpOverrides<
    z.ZodObject,
    SignedInOperation["output"],
    z.ZodObject,
    z.ZodObject
  >,
  { app, attachmentStorage, queue, user }: McpToolContext,
): void {
  const inputSchema = mcp.input?.schema ?? operation.input;
  const outputSchema =
    mcp.output?.schema ??
    (operation.output instanceof z.ZodObject ? operation.output : undefined);
  const register = (name: string, schema: z.ZodObject, deprecated: boolean) =>
    server.registerTool(
      name,
      {
        title: mcp.title,
        description: operation.description,
        inputSchema: schema,
        ...(outputSchema ? { outputSchema } : undefined),
        annotations: { ...operation.annotations, openWorldHint: false },
      },
      async (rawInput) => {
        // The SDK already parsed the input with `schema`.
        const input = withThreadInputKeys(inputSchema, rawInput);
        const missing = missingThreadInputKey(inputSchema, input);
        if (missing) {
          return mcpToolError(`Invalid input. ${missing}: Required.`);
        }
        try {
          const services = { app, attachmentStorage, queue };
          const result = await operation.run(
            user,
            mcp.input
              ? operation.input.parse(
                  await mcp.input.toInput(input, services, user),
                )
              : input,
            services,
          );
          const output = mcp.output
            ? await mcp.output.toOutput(result, services, user)
            : result;
          return mcpToolResult(
            outputSchema && deprecated
              ? withDeprecatedConversationKeys(outputSchema, output)
              : output,
          );
        } catch (error) {
          return apiToolError(error);
        }
      },
    );
  const deprecatedName = DEPRECATED_OPERATION_NAMES[operation.name];
  if (deprecatedName) {
    register(operation.name, inputSchema, false);
    register(deprecatedName, deprecatedInputSchema(inputSchema), true);
  } else {
    // A client that kept the name may still send the old input keys.
    register(operation.name, withDeprecatedInputKeys(inputSchema), false);
  }
}
