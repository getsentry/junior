import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { JUNIOR_VERSION } from "@/version";
import { operations } from "../operations";
import type { McpScope } from "@/api/oauth/scopes";
import type { McpToolContext } from "./tool-context";
import { registerMcpOperationTool } from "./tools/operation";
import { registerCreateThreadTool } from "./tools/create-thread";
import { registerGetAutomationTool } from "./tools/get-automation";
import { registerSearchThreadsTool } from "./tools/search-threads";
import { registerSendMessageTool } from "./tools/send-message";

type RegisterTool = (server: McpServer, context: McpToolContext) => void;

const TOOLS_BY_SCOPE: Record<McpScope, readonly RegisterTool[]> = {
  "conversations:read": [registerSearchThreadsTool],
  "conversations:manage": [],
  "conversations:write": [registerCreateThreadTool, registerSendMessageTool],
  "inbox_items:read": [],
  "automations:read": [registerGetAutomationTool],
  "automations:manage": [],
  "automations:write": [],
};

function readInstructions(agentName: string): string {
  return `${agentName} is a Slack agent. These tools read and manage your ${agentName} threads and automations, and read your inbox items. They cannot send a message. To ask ${agentName} for work or to answer an inbox item, use the Slack or dashboard link in a result.`;
}

function writeInstructions(agentName: string): string {
  return `${agentName} is a Slack agent. These tools read and manage your ${agentName} threads and automations, and read your inbox items. createThread and sendMessage send a message as you, and ${agentName} works on it in the background. They return a \`cursor\`. Call getThread with \`after\` set to the newest \`cursor\` to read the new messages. Repeat until \`turnActive\` is false and \`hasMore\` is not set. \`authorization\` means a turn waits for you to connect an account. To answer an inbox item, use the dashboard link in a result.`;
}

const MCP_SERVER_VERSION_HEADER = "x-junior-version";

function createMcpServer(
  context: McpToolContext,
  scopes: readonly McpScope[],
): McpServer {
  const server = new McpServer(
    { name: "junior", version: JUNIOR_VERSION },
    {
      instructions: scopes.includes("conversations:write")
        ? writeInstructions(context.app.config.bot.name)
        : readInstructions(context.app.config.bot.name),
    },
  );
  for (const scope of scopes) {
    for (const register of TOOLS_BY_SCOPE[scope]) register(server, context);
  }
  for (const operation of operations) {
    if (operation.mcp && scopes.includes(operation.mcp.scope)) {
      registerMcpOperationTool(server, operation, operation.mcp, context);
    }
  }
  return server;
}

async function handleLegacyRequest(
  request: Request,
  server: McpServer,
): Promise<Response> {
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

async function handleModernRequest(
  request: Request,
  createServer: () => McpServer,
): Promise<Response> {
  const handler = createMcpHandler(createServer, { legacy: "reject" });
  try {
    return await handler.fetch(request);
  } finally {
    await handler.close();
  }
}

export async function handleMcpServerRequest(
  request: Request,
  args: McpToolContext & { scopes: readonly McpScope[] },
): Promise<Response> {
  const { scopes, ...context } = args;
  const createServer = () => createMcpServer(context, scopes);
  const response = (await isLegacyRequest(request))
    ? await handleLegacyRequest(request, createServer())
    : await handleModernRequest(request, createServer);
  response.headers.set(MCP_SERVER_VERSION_HEADER, JUNIOR_VERSION);
  return response;
}
