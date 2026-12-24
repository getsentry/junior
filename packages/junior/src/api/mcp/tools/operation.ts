import type { AppContext } from "@/app/context-types";
import { vercelWaitUntil } from "@/wait-until";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { McpOverrides, SignedInOperation } from "@/operations/operation";
import {
  apiToolError,
  mcpToolResult,
  type McpToolContext,
} from "@/operations/mcp-tool-context";

export function registerMcpOperationTool(
  server: McpServer,
  operation: SignedInOperation,
  mcp: McpOverrides<
    z.ZodObject,
    SignedInOperation["output"],
    z.ZodObject,
    z.ZodObject
  >,
  { app, attachmentStorage, user }: McpToolContext<AppContext>,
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
