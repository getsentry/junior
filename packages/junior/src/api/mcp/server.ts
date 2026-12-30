import type { AppContext } from "@/app/context-types";
import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { JUNIOR_VERSION } from "@/version";
import { operations } from "../operations";
import type { McpScope } from "@/operations/mcp-scopes";
import { createMcpEvents } from "./events";
import type { McpToolContext } from "@/operations/mcp-tool-context";
import { registerMcpOperationTool } from "./tools/operation";
import { registerCreateThreadTool } from "./tools/create-thread";
import { registerGetAutomationTool } from "./tools/get-automation";
import { registerSearchThreadsTool } from "./tools/search-threads";
import { registerSendMessageTool } from "./tools/send-message";

type RegisterTool = (
  server: McpServer,
  context: McpToolContext<AppContext>,
) => void;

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

function writeInstructions(agentName: string, events: boolean): string {
  const follow = events
    ? " Or subscribe to the `thread.updated` event with the `threadId` and that `cursor`: it sends each new message and the end of each turn."
    : "";
  return `${agentName} is a Slack agent. These tools read and manage your ${agentName} threads and automations, and read your inbox items. createThread and sendMessage send a message as you, and ${agentName} works on it in the background. They return a \`cursor\`. Call getThread with \`after\` set to the newest \`cursor\` to read the new messages. Repeat until \`turnActive\` is false and \`hasMore\` is not set.${follow} \`authorizations\` means a turn waits for the user to connect accounts. Show the user each \`url\`, because only they can sign in. An expired link is no longer in \`authorizations\`: to get a new one, call sendMessage and ask for it. To answer an inbox item, use the dashboard link in a result.`;
}

function createMcpServer(
  context: McpToolContext<AppContext>,
  scopes: readonly McpScope[],
  legacy: boolean,
): McpServer {
  const events = legacy ? undefined : createMcpEvents(context, scopes);
  const server = new McpServer(
    { name: "junior", version: JUNIOR_VERSION },
    {
      instructions: scopes.includes("conversations:write")
        ? writeInstructions(
            context.app.config.bot.name,
            !legacy && scopes.includes("conversations:read"),
          )
        : readInstructions(context.app.config.bot.name),
      ...(events ? { extensions: [events] } : undefined),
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

export async function handleMcpServerRequest(
  request: Request,
  args: McpToolContext<AppContext> & { scopes: readonly McpScope[] },
): Promise<Response> {
  const { scopes, ...context } = args;
  return (await isLegacyRequest(request))
    ? handleLegacyRequest(request, createMcpServer(context, scopes, true))
    : createMcpHandler(() => createMcpServer(context, scopes, false), {
        legacy: "reject",
      }).fetch(request);
}
