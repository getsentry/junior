import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import type { PluginDefinition } from "@/chat/plugins/types";
import { useAppContext } from "../../fixtures/app-context";
import { useLogRecords } from "../../fixtures/logging";
import { serveMcpServer } from "../../fixtures/mcp-http-server";
import { useSentryCapture } from "../../fixtures/sentry";

const MCP_URL = "https://mcp.example.com/mcp";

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
        url: MCP_URL,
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
  const inspect = vi.fn<() => CallToolResult>();

  beforeEach(() => {
    inspect.mockReset();
    inspect.mockReturnValue({
      content: [{ type: "text", text: "private result" }],
    });
    serveMcpServer(MCP_URL, [
      {
        name: "inspect",
        description: "Inspect a private value.",
        call: inspect,
      },
    ]);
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
      inspect.mockReturnValue({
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
