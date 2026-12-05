import { describe, expect, it } from "vitest";
import { listAutomationVersionsOperation } from "@/api/automations/operations";
import {
  readViewerAutomationEdit,
  updateViewerAutomation,
} from "@/chat/automations/edit";
import type { AutomationToolContext } from "@/chat/automations/tool-access";
import { createActivateAutomationVersionTool } from "@/chat/automations/tools/activate-version";
import type { EventCatalog } from "@/chat/events/catalog";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { context } from "../fixtures/event-automations";
import { seedMcpAutomation } from "../fixtures/mcp-tools";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const NO_EVENTS: EventCatalog = {};
const AUTOMATION_ID = "sched_version_digest";

/** The tool context of a Slack Turn that one person started in `C123`. */
function slackTurn(userId: string): AutomationToolContext {
  return {
    actor: { platform: "slack", teamId: "T123", userId },
    conversationId: `slack:C123:${AUTOMATION_ID}`,
    destination: { platform: "slack", teamId: "T123", channelId: "C123" },
    titleModelId: "test-model",
    users: { resolveActor: async () => undefined },
    visibility: "public",
  };
}

async function execute<T>(tool: { execute?: Function }, input: unknown) {
  if (!tool.execute) throw new Error("tool execute function missing");
  return (await tool.execute(input, { toolCallId: "call-1" })) as T;
}

type ListedVersions = {
  versions: { version: number; current: boolean; title: string | null }[];
};

describe("Automation version tools", () => {
  it("lists saved versions and restores an older one as a new version", async () => {
    const email = "version-tools@example.com";
    await seedMcpAutomation(testApp(), {
      email,
      id: AUTOMATION_ID,
      instruction: "Post the weekly issue digest.",
      slackUserId: "U123",
      title: "Weekly digest",
      visibility: "public",
    });
    const creator = await resolveViewerUser(testApp(), email);
    const read = await readViewerAutomationEdit(
      testApp(),
      creator!,
      AUTOMATION_ID,
    );
    await updateViewerAutomation(testApp(), creator!, AUTOMATION_ID, {
      kind: "scheduled",
      revision: read.revision,
      title: "Daily digest",
    });
    // Anyone in the channel manages a public Automation.
    const reader = slackTurn("U456");
    const list = () =>
      execute<ListedVersions>(
        createAgentOperationTool(
          listAutomationVersionsOperation,
          context(testApp(), "U456", "C123", "public", undefined, "T123"),
        ),
        { automation_id: AUTOMATION_ID },
      );

    const before = await list();
    const original = before.versions.find(
      (version) => version.title === "Weekly digest",
    );
    const restored = await execute<{ automation: { title: string | null } }>(
      createActivateAutomationVersionTool(testApp(), reader, NO_EVENTS),
      { automation_id: AUTOMATION_ID, version: original?.version },
    );
    const after = await list();

    expect(
      before.versions.map(({ title, current }) => [title, current]),
    ).toEqual([
      ["Daily digest", true],
      ["Weekly digest", false],
    ]);
    expect(restored.automation.title).toBe("Weekly digest");
    expect(after.versions[0]).toMatchObject({
      version: before.versions.length + 1,
      current: true,
      title: "Weekly digest",
    });
  });

  it("refuses a version that does not exist", async () => {
    await seedMcpAutomation(testApp(), {
      email: "version-tools-missing@example.com",
      id: AUTOMATION_ID,
      instruction: "Post the weekly issue digest.",
      slackUserId: "U123",
      title: "Weekly digest",
      visibility: "public",
    });

    await expect(
      execute(
        createActivateAutomationVersionTool(
          testApp(),
          slackTurn("U123"),
          NO_EVENTS,
        ),
        { automation_id: AUTOMATION_ID, version: 99 },
      ),
    ).rejects.toThrow(ToolInputError);
  });
});
