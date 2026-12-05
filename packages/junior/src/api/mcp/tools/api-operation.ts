import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import type { ApiOperation } from "../../operation";
import {
  apiToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

/**
 * Register an API operation as an MCP tool, with its MCP result when it
 * declares one. A client error from the operation becomes a tool error. MCP
 * output schemas must be objects, so a union output is listed without one.
 */
export function registerApiOperationTool(
  server: McpServer,
  operation: ApiOperation,
  { app, queue, user }: McpToolContext,
): void {
  server.registerTool(
    operation.name,
    {
      title: operation.title,
      description: operation.description,
      inputSchema: operation.input,
      ...(operation.mcp
        ? { outputSchema: operation.mcp.output }
        : operation.output instanceof z.ZodObject
          ? { outputSchema: operation.output }
          : undefined),
      annotations: { ...operation.annotations, openWorldHint: false },
    },
    async (input) => {
      try {
        const services = { app, queue };
        const result = await operation.run(user, input, services);
        return mcpToolResult(
          operation.mcp ? operation.mcp.toOutput(result, services) : result,
        );
      } catch (error) {
        return apiToolError(error);
      }
    },
  );
}
