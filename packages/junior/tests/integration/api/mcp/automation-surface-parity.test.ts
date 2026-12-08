/**
 * An Automation capability on one model-facing surface exists on the other
 * too ("the same work through the dashboard API, the MCP server, and the
 * agent tools" in `design/automations.md`). The API and MCP share each
 * operation, so this compares the MCP tools with the agent tools.
 */
import { createSlackSource } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import type { JuniorApp } from "@/app";
import { AUTOMATIONS_TOOL_SOURCE } from "@/automations/tool-source";
import { turnBehavior } from "@/conversations/kind-behavior";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  connectMcpClient,
  createMcpTestApp,
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_VIEWER,
  withMcpClient,
} from "../../../fixtures/mcp-http";

/**
 * Tools on one surface only, and why. Add an entry only when the other
 * surface offers the same work another way, or when the gap is in
 * `design/automations.md`.
 */
const MCP_ONLY: Record<string, string> = {
  getAutomation: "searchAutomations takes an automation ID.",
  setAutomationLifecycle: "updateAutomation sets `status`.",
};
const AGENT_ONLY: Record<string, string> = {};

async function mcpAutomationTools({ app }: JuniorApp): Promise<string[]> {
  // An empty scope asks for every scope.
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
      conversationId: "slack:C123:1700000000.100000",
      destination: { platform: "slack", teamId: "T123", channelId: "C123" },
      egress: { fetch: async () => new Response("ok") },
      source,
      turnTools: turnBehavior({
        kind: "thread",
        hasParent: false,
        personInput: true,
      }).tools,
      workspace: {} as ToolRuntimeContext["workspace"],
    } as ToolRuntimeContext,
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
