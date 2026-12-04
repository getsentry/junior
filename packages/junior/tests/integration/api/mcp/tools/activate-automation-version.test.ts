import { describe, expect, it } from "vitest";
import {
  connectMcpTools,
  MCP_TEST_VIEWER,
  mockMcpDashboardConfig,
} from "../../../../fixtures/mcp-http";
import { seedMcpAutomation } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

mockMcpDashboardConfig();

describe("listAutomationVersions and activateAutomationVersion MCP tools", () => {
  it("lists saved versions and restores an older one as a new version", async () => {
    await seedMcpAutomation(testApp(), {
      email: MCP_TEST_VIEWER,
      id: "sched_viewer_digest",
      instruction: "Post the weekly issue digest.",
      slackUserId: "U123",
      title: "Weekly digest",
      visibility: "public",
    });
    const call = await connectMcpTools();
    const read = await call("getAutomation", { id: "sched_viewer_digest" });
    const updated = await call("updateAutomation", {
      id: "sched_viewer_digest",
      kind: "scheduled",
      revision: (read.structuredContent as { settings: { revision: string } })
        .settings.revision,
      title: "Daily digest",
    });

    const listed = await call("listAutomationVersions", {
      id: "sched_viewer_digest",
    });
    const { versions } = listed.structuredContent as {
      versions: { version: number; definition: { title?: string } }[];
    };
    const original = versions.find(
      (version) => version.definition.title === "Weekly digest",
    );
    const restored = await call("activateAutomationVersion", {
      id: "sched_viewer_digest",
      version: original?.version,
      revision: (updated.structuredContent as { revision: string }).revision,
    });

    expect(versions.length).toBeGreaterThanOrEqual(2);
    expect(restored.structuredContent).toMatchObject({
      title: "Weekly digest",
    });
  });
});
