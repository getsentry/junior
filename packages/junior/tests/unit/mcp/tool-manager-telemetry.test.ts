import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginDefinition } from "@/chat/plugins/types";
import { useAppContext } from "../../fixtures/app-context";
import { useLogRecords } from "../../fixtures/logging";
import { useSentryCapture } from "../../fixtures/sentry";

const { resultMock } = vi.hoisted(() => ({
  resultMock: vi.fn(),
}));

vi.mock("@/chat/mcp/client", () => ({
  McpAuthorizationRequiredError: class McpAuthorizationRequiredError extends Error {},
  PluginMcpClient: class PluginMcpClient {
    async listTools() {
      return [
        {
          name: "inspect",
          description: "Inspect a private value.",
          inputSchema: { type: "object", properties: {} },
        },
      ];
    }

    async callTool() {
      return await resultMock();
    }

    async close() {}
  },
}));

import { McpToolManager } from "@/chat/mcp/tool-manager";

function buildPlugin(): PluginDefinition {
  return {
    dir: "/tmp/plugins/demo",
    skillsDir: "/tmp/plugins/demo/skills",
    manifest: {
      name: "demo",
      displayName: "Demo",
      description: "Demo MCP plugin",
      configKeys: [],
      mcp: {
        transport: "http",
        url: "https://mcp.example.com",
      },
    },
  };
}

const testApp = useAppContext();
const records = useLogRecords();
const sentry = useSentryCapture();

function spanWith(attribute: string) {
  return sentry.spans.find((span) => span.attributes?.[attribute] !== undefined)
    ?.attributes;
}

describe("McpToolManager telemetry", () => {
  beforeEach(() => {
    resultMock.mockReset();
    resultMock.mockResolvedValue({
      content: [{ type: "text", text: "private result" }],
      isError: false,
    });
  });

  it("warns when an MCP tool omits behavioral annotations", async () => {
    const manager = new McpToolManager(testApp(), [buildPlugin()]);

    await manager.activateProvider("demo");

    expect(records).toContainEqual(
      expect.objectContaining({
        eventName: "mcp.tool_annotations.missing",
        level: "warn",
        attributes: expect.objectContaining({
          "app.plugin.name": "demo",
          "gen_ai.tool.name": "inspect",
          "app.tool.missing_annotations":
            "destructiveHint,idempotentHint,openWorldHint,readOnlyHint",
        }),
      }),
    );
  });

  it("reports metadata for private MCP results without exposing content", async () => {
    const manager = new McpToolManager(testApp(), [buildPlugin()]);
    await manager.activateProvider("demo");
    const [tool] = manager.getResolvedActiveTools();

    await tool!.execute({}, { conversationPrivacy: "private" });

    const result = spanWith("gen_ai.tool.call.result")?.[
      "gen_ai.tool.call.result"
    ];
    expect(result).toContain('"type":"object"');
    expect(result).not.toContain("private result");
  });

  it.each(["private", "public"] as const)(
    "keeps provider tool error text out of %s telemetry",
    async (conversationPrivacy) => {
      const providerText = "SENSITIVE_CANARY";
      resultMock.mockResolvedValue({
        content: [{ type: "text", text: providerText }],
        isError: true,
      });
      const manager = new McpToolManager(testApp(), [buildPlugin()]);
      await manager.activateProvider("demo");
      const [tool] = manager.getResolvedActiveTools();

      await expect(tool!.execute({}, { conversationPrivacy })).rejects.toThrow(
        providerText,
      );

      expect(spanWith("exception.message")?.["exception.message"]).toBe(
        "MCP tool call failed",
      );
      expect(JSON.stringify(sentry.spans)).not.toContain(providerText);
    },
  );
});
