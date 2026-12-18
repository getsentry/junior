import {
  type CallToolRequestParams,
  type CallToolResult,
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  type Tool,
} from "@modelcontextprotocol/server";
import type { McpGateway, ProviderSession } from "./gateway";
import { callLoadSkill, LOAD_SKILL, loadSkillTool } from "./load-skill";
import {
  callConnectAccount,
  callProviderTool,
  CONNECT_ACCOUNT,
  listProviderTools,
} from "./provider-tools";
import { reportErrors } from "./report-errors";
import { errorResult } from "./tool-result";

async function withSession<T>(
  gateway: McpGateway,
  run: (session: ProviderSession) => Promise<T>,
): Promise<T> {
  const session = gateway.openSession();
  try {
    return await run(session);
  } finally {
    await reportErrors(gateway, () => session.close(), undefined);
  }
}

async function listTools(gateway: McpGateway): Promise<Tool[]> {
  const [skills, tools] = await Promise.all([
    reportErrors(gateway, () => gateway.skills.list(), []),
    withSession(gateway, (session) => listProviderTools(gateway, session)),
  ]);
  return [...(skills.length > 0 ? [loadSkillTool(skills)] : []), ...tools];
}

async function callTool(
  gateway: McpGateway,
  { arguments: args = {}, name }: CallToolRequestParams,
  signal: AbortSignal,
): Promise<CallToolResult | undefined> {
  if (name === LOAD_SKILL) return await callLoadSkill(gateway.skills, args);
  if (name === CONNECT_ACCOUNT) return callConnectAccount(gateway);
  return await withSession(gateway, (session) =>
    callProviderTool(gateway, session, { arguments: args, name, signal }),
  );
}

function createServer(gateway: McpGateway): Server {
  const server = new Server(
    { name: "junior-mcp-gateway", version: gateway.version },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler("tools/list", async () => ({
    tools: await listTools(gateway),
  }));
  server.setRequestHandler("tools/call", async ({ params }, { mcpReq }) => {
    const result = await reportErrors(
      gateway,
      () => callTool(gateway, params, mcpReq.signal),
      errorResult(
        "The call failed, and its result is unknown. If it changes something, check whether it did before you try again.",
      ),
    );
    if (!result) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Unknown tool: ${params.name}`,
      );
    }
    return result;
  });
  return server;
}

export async function handleMcpGatewayRequest(
  request: Request,
  gateway: McpGateway,
): Promise<Response> {
  const handler = createMcpHandler(() => createServer(gateway));
  try {
    return await handler.fetch(request);
  } finally {
    await handler.close();
  }
}
