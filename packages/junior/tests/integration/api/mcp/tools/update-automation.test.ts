import { describe, expect, it } from "vitest";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
  mockMcpDashboardConfig,
} from "../../../../fixtures/mcp-http";
import { seedMcpAutomation } from "../../../../fixtures/mcp-tools";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

mockMcpDashboardConfig();

async function seedViewerAutomation() {
  await seedMcpAutomation(testApp(), {
    email: MCP_TEST_VIEWER,
    id: "sched_viewer_digest",
    instruction: "Post the weekly issue digest.",
    slackUserId: "U123",
    title: "Weekly digest",
    visibility: "public",
  });
}

async function readRevision(call: Awaited<ReturnType<typeof connectMcpTools>>) {
  const read = await call("getAutomation", { id: "sched_viewer_digest" });
  return (read.structuredContent as { settings: { revision: string } }).settings
    .revision;
}

describe("updateAutomation MCP tool", () => {
  it("saves the named fields with the read revision and keeps the rest", async () => {
    await seedViewerAutomation();
    const call = await connectMcpTools();
    const revision = await readRevision(call);

    const updated = await call("updateAutomation", {
      id: "sched_viewer_digest",
      kind: "scheduled",
      revision,
      title: "Daily digest",
      task: { kind: "instruction", instruction: "Post the daily digest." },
    });

    expect(updated.isError).toBeFalsy();
    expect(updated.structuredContent).toMatchObject({
      id: "sched_viewer_digest",
      kind: "scheduled",
      credentialMode: "creator",
      task: { kind: "instruction", instruction: "Post the daily digest." },
      title: "Daily digest",
    });
    expect(
      (updated.structuredContent as { revision: string }).revision,
    ).not.toBe(revision);
  });

  it("rejects a stale revision, a field of the other kind, and a hidden Automation", async () => {
    await seedViewerAutomation();
    await seedMcpAutomation(testApp(), {
      email: MCP_TEST_OTHER_VIEWER,
      id: "sched_other_private",
      instruction: "This private Automation must stay hidden.",
      slackUserId: "U456",
      title: "Private check",
      visibility: "private",
    });
    const call = await connectMcpTools();
    const revision = await readRevision(call);
    await call("updateAutomation", {
      id: "sched_viewer_digest",
      kind: "scheduled",
      revision,
      title: "First edit",
    });

    const stale = await call("updateAutomation", {
      id: "sched_viewer_digest",
      kind: "scheduled",
      revision,
      title: "Second edit",
    });
    const otherKind = await call("updateAutomation", {
      id: "sched_viewer_digest",
      kind: "scheduled",
      revision: await readRevision(call),
      trigger: { namespace: "github", label: "repo", events: ["issue.opened"] },
    });
    const hidden = await call("updateAutomation", {
      id: "sched_other_private",
      kind: "scheduled",
      revision,
      title: "Taken",
    });

    expect(stale).toMatchObject({ isError: true });
    expect(JSON.stringify(stale.content)).toContain("changed");
    expect(otherKind).toMatchObject({ isError: true });
    expect(JSON.stringify(otherKind.content)).toContain("trigger");
    expect(hidden).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Automation was not found." }],
    });
  });
});
