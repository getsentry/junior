import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { notionPlugin } from "@sentry/junior-notion";
import { afterEach, describe, expect, it, vi } from "vitest";

const { listToolsMock } = vi.hoisted(() => ({
  listToolsMock: vi.fn(),
}));

vi.mock("@/chat/mcp/client", () => ({
  McpAuthorizationRequiredError: class extends Error {},
  PluginMcpClient: class {
    async listTools() {
      return await listToolsMock();
    }

    async close() {}
  },
}));

import { McpToolManager } from "@/chat/mcp/tool-manager";
import {
  defineJuniorPlugins,
  pluginCatalogConfigFromPluginSet,
} from "@/plugins";
import { createTestAppContext } from "../../fixtures/app-context";

const readTools = ["notion-search", "notion-fetch"];
const writeTools = ["notion-move-pages", "notion-delete-pages"];

afterEach(() => {
  listToolsMock.mockReset();
});

describe("Notion plugin package", () => {
  it("registers the shipped manifest and exposes every MCP tool, reviewing all but reads", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-notion-package-"),
    );
    const packageRoot = path.join(
      tempRoot,
      "node_modules",
      "@sentry",
      "junior-notion",
    );
    await fs.mkdir(path.dirname(packageRoot), { recursive: true });
    await fs.cp(
      path.resolve(import.meta.dirname, "../../../../junior-notion"),
      packageRoot,
      { recursive: true },
    );
    await fs.writeFile(
      path.join(tempRoot, "package.json"),
      JSON.stringify({
        name: "notion-test-app",
        private: true,
        dependencies: { "@sentry/junior-notion": "0.154.0" },
      }),
      "utf8",
    );
    const app = createTestAppContext({
      paths: { cwd: tempRoot, pluginRoots: [] },
      pluginConfig: pluginCatalogConfigFromPluginSet(
        defineJuniorPlugins([notionPlugin()]),
      ),
    });
    const providers = app.catalog.getProviders();

    expect(providers).toHaveLength(1);
    expect(providers[0]?.manifest.mcp).toMatchObject({
      url: "https://mcp.notion.com/mcp",
    });
    expect(providers[0]?.manifest.mcp?.allowedTools).toBeUndefined();
    expect(providers[0]?.manifest.accounts?.serviceAccount?.tools).toEqual(
      expect.not.arrayContaining(writeTools),
    );

    listToolsMock.mockResolvedValue(
      [...readTools, ...writeTools].map((name) => ({
        name,
        description: `Notion ${name}`,
        inputSchema: { type: "object", properties: {} },
      })),
    );

    const manager = new McpToolManager(app, providers);
    await manager.activateProvider("notion");

    expect(
      manager
        .getActiveToolCatalog()
        .map((tool) => [tool.rawName, tool.skipReview ?? false]),
    ).toEqual([
      ...readTools.map((name) => [name, true]),
      ...writeTools.map((name) => [name, false]),
    ]);
  });
});
