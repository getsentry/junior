/**
 * Own the MCP server behind `/api/mcp`. A tool that the REST API also serves
 * is an API operation, registered by `tools/api-operation.ts`; each other tool
 * lives in its own file under `tools/`.
 *
 * Each request gets a new server and a stateless transport that answers with
 * JSON. No MCP session or SSE stream outlives the request, so the route works
 * on any app instance and is not limited by the live-stream duration.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { JUNIOR_VERSION } from "@/version";
import { automationOperations } from "../automations/operations";
import { conversationOperations } from "../conversations/operations";
import { inboxItemOperations } from "../inbox-items/operations";
import type { SignedInOperation } from "../operation";
import type { McpScope } from "./oauth/scopes";
import type { McpToolContext } from "./tool-context";
import { registerMcpOperationTool } from "./tools/operation";
import { registerCreateConversationTool } from "./tools/create-conversation";
import { registerGetAutomationTool } from "./tools/get-automation";
import { registerGetConversationTool } from "./tools/get-conversation";
import { registerSearchAutomationsTool } from "./tools/search-automations";
import { registerListConversationMessagesTool } from "./tools/list-conversation-messages";
import { registerMarkConversationReadTool } from "./tools/mark-conversation-read";
import { registerSearchConversationsTool } from "./tools/search-conversations";
import { registerSendMessageTool } from "./tools/send-message";

type RegisterTool = (server: McpServer, context: McpToolContext) => void;

/** Operations that MCP serves when they set `mcp`. Each names its scope. */
const OPERATIONS: readonly SignedInOperation[] = [
  ...conversationOperations,
  ...automationOperations,
  ...inboxItemOperations,
];

/**
 * The hand-written tools that each scope unlocks. A client sees only its
 * granted tools.
 */
const TOOLS_BY_SCOPE: Record<McpScope, readonly RegisterTool[]> = {
  "conversations:read": [
    registerSearchConversationsTool,
    registerGetConversationTool,
    registerListConversationMessagesTool,
  ],
  "conversations:manage": [registerMarkConversationReadTool],
  "conversations:write": [
    registerCreateConversationTool,
    registerSendMessageTool,
  ],
  "inbox_items:read": [],
  "automations:read": [
    registerSearchAutomationsTool,
    registerGetAutomationTool,
  ],
  "automations:manage": [],
  "automations:write": [],
};

function readInstructions(agentName: string): string {
  return `${agentName} is a Slack agent. These tools read and manage your ${agentName} conversations and automations, and read your inbox items. They cannot send a message. To ask ${agentName} for work or to answer an inbox item, use the Slack or dashboard link in a result.`;
}

function writeInstructions(agentName: string): string {
  return `${agentName} is a Slack agent. These tools read and manage your ${agentName} conversations and automations, and read your inbox items. createConversation and sendMessage send a message as you, and ${agentName} works on it in the background. They return a \`cursor\`. Call getConversation with \`after\` set to the newest \`cursor\` to read the new messages. Repeat until \`turnActive\` is false and \`hasMore\` is not set. \`authorization\` means a turn waits for you to connect an account. To answer an inbox item, use the dashboard link in a result.`;
}

/** Build the MCP server for one authenticated user and granted scopes. */
function createMcpServer(
  context: McpToolContext,
  scopes: readonly McpScope[],
): McpServer {
  const server = new McpServer(
    { name: "junior", version: JUNIOR_VERSION },
    {
      instructions: scopes.includes("conversations:write")
        ? writeInstructions(context.app.config.bot.userName)
        : readInstructions(context.app.config.bot.userName),
    },
  );
  for (const scope of scopes) {
    for (const register of TOOLS_BY_SCOPE[scope]) register(server, context);
  }
  for (const operation of OPERATIONS) {
    if (operation.mcp && scopes.includes(operation.mcp.scope)) {
      registerMcpOperationTool(server, operation, operation.mcp, context);
    }
  }
  return server;
}

/** Answer one Streamable HTTP POST for an authenticated user. */
export async function handleMcpServerRequest(
  request: Request,
  args: McpToolContext & { scopes: readonly McpScope[] },
): Promise<Response> {
  const { scopes, ...context } = args;
  const server = createMcpServer(context, scopes);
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
