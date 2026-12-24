import type { AppContext } from "@/app/context-types";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import type { JuniorApp } from "@/app";
import { AUTOMATIONS_TOOL_SOURCE } from "@/automations/tool-source";
import { turnBehavior } from "@/threads/kind-behavior";
import { createTools } from "@/app/tool-support/create-tools";
import { createToolState } from "@/chat/tool-runtime/tool-state";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import {
  connectMcpClient,
  createMcpTestApp,
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_VIEWER,
  withMcpClient,
} from "../../../fixtures/mcp-http";

const MCP_ONLY: Record<string, string> = {
  getAutomation: "searchAutomations takes an automation ID.",
  setAutomationLifecycle: "updateAutomation sets `status`.",
};
const AGENT_ONLY: Record<string, string> = {};

async function mcpAutomationTools({ app }: JuniorApp): Promise<string[]> {
  const token = await connectMcpClient(app, MCP_TEST_VIEWER, "");
  const { tools } = await withMcpClient(app, token, (client) =>
    client.listTools(),
  );
  return tools
    .filter((tool) => /Automation/.test(tool.name))
    .map((tool) => tool.name);
}

function agentAutomationTools({ context: app }: JuniorApp): string[] {
  const source = createSlackSource({
    teamId: "T123",
    channelId: "C123",
    visibility: "public",
  });
  const tools = createTools(
    [],
    {},
    {
      app,
      threadId: "slack:C123:1700000000.100000",
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      egress: { fetch: async () => new Response("ok") },
      source,
      turnTools: turnBehavior({
        kind: "thread",
        hasParent: false,
        personInput: true,
      }).tools,
      workspace: {} as ToolRuntimeContext["workspace"],
    } as ToolRuntimeContext<AppContext>,
    { toolState: createToolState() },
  );
  return Object.entries(tools)
    .filter(([, tool]) => tool.source?.id === AUTOMATIONS_TOOL_SOURCE.id)
    .map(([name]) => name);
}

describe("Automation surface parity", () => {
  it("offers each Automation tool on MCP and in the agent tools", async () => {
    const junior = await createMcpTestApp({
      allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    });
    const mcp = new Set(await mcpAutomationTools(junior));
    const agent = new Set(agentAutomationTools(junior));

    expect({
      mcpOnly: [...mcp].filter((name) => !agent.has(name)).sort(),
      agentOnly: [...agent].filter((name) => !mcp.has(name)).sort(),
    }).toEqual({
      mcpOnly: Object.keys(MCP_ONLY).sort(),
      agentOnly: Object.keys(AGENT_ONLY).sort(),
    });
  });
});
