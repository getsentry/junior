import { vercelWaitUntil } from "@/handlers/wait-until";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";
import type { McpOverrides, SignedInOperation } from "../../operation";
import {
  apiToolError,
  mcpToolResult,
  type McpToolContext,
} from "../tool-context";

/**
 * Register an operation as an MCP tool, with its MCP input and output when
 * it overrides them. A client error from the operation becomes a tool error.
 * MCP output schemas must be objects, so a union output is listed without
 * one.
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
  server.registerTool(
    operation.name,
    {
      title: mcp.title,
      description: operation.description,
      inputSchema: mcp.input?.schema ?? operation.input,
      ...(mcp.output
        ? { outputSchema: mcp.output.schema }
        : operation.output instanceof z.ZodObject
          ? { outputSchema: operation.output }
          : undefined),
      annotations: { ...operation.annotations, openWorldHint: false },
    },
    async (input) => {
      try {
        const services = {
          app,
          attachmentStorage,
          queue,
          waitUntil: vercelWaitUntil,
        };
        const result = await operation.run(
          user,
          mcp.input
            ? operation.input.parse(
                await mcp.input.toInput(input, services, user),
              )
            : input,
          services,
        );
        return mcpToolResult(
          mcp.output
            ? await mcp.output.toOutput(result, services, user)
            : result,
        );
      } catch (error) {
        return apiToolError(error);
      }
    },
  );
}
