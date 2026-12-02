import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type {
  CallToolResult,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { HttpResponse } from "msw";
import type { ZodType } from "zod";

export interface McpJsonRpcMessage {
  id?: unknown;
  method: string;
}

/** Answer the MCP handshake and list one tool, for MSW-backed MCP server fakes. */
export function mcpHandshakeResponse(
  message: McpJsonRpcMessage,
  serverName: string,
): Response {
  switch (message.method) {
    case "initialize":
      return HttpResponse.json({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version: "1.0.0" },
        },
      });
    case "notifications/initialized":
      return new HttpResponse(null, { status: 202 });
    case "tools/list":
      return HttpResponse.json({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: [
            {
              name: "status",
              description: "Pipeline status",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        },
      });
    default:
      return HttpResponse.json(
        {
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "unsupported" },
        },
        { status: 400 },
      );
  }
}

/** One tool of a fake MCP server. `call` answers `tools/call`. */
export interface McpFakeTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, ZodType>;
  annotations?: ToolAnnotations;
  call?: (
    args: Record<string, unknown>,
  ) => CallToolResult | Promise<CallToolResult>;
}

/**
 * Answer one Streamable HTTP POST with a real stateless `McpServer` that
 * serves `tools`. A tool without `call` returns `pong`.
 */
export async function mcpServerResponse(
  request: Request,
  serverName: string,
  tools: readonly McpFakeTool[],
): Promise<Response> {
  const server = new McpServer({ name: serverName, version: "1.0.0" });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema ?? {},
        annotations: tool.annotations,
      },
      async (args) =>
        tool.call
          ? await tool.call(args)
          : { content: [{ type: "text", text: "pong" }] },
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: undefined,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
