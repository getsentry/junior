import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import type { SignedInApiOperation } from "../../operation";
import {
  apiToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

/**
 * Register an API operation as an MCP tool, with its MCP projection when it
 * declares one. A client error from the operation becomes a tool error. MCP
 * output schemas must be objects, so a union output is listed without one.
 */
export function registerApiOperationTool(
  server: McpServer,
  operation: SignedInApiOperation,
  { app, queue, user }: McpToolContext,
): void {
  const { mcp } = operation;
  server.registerTool(
    operation.name,
    {
      title: operation.title,
      description: operation.description,
      inputSchema: mcp?.input?.schema ?? operation.input,
      ...(mcp?.output
        ? { outputSchema: mcp.output.schema }
        : operation.output instanceof z.ZodObject
          ? { outputSchema: operation.output }
          : undefined),
      annotations: { ...operation.annotations, openWorldHint: false },
    },
    async (input) => {
      try {
        const services = { app, queue };
        const result = await operation.run(
          user,
          mcp?.input
            ? operation.input.parse(await mcp.input.toInput(input, services))
            : input,
          services,
        );
        return mcpToolResult(
          mcp?.output ? mcp.output.toOutput(result, services) : result,
        );
      } catch (error) {
        return apiToolError(error);
      }
    },
  );
}
