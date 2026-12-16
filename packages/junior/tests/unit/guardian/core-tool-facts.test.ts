import { describe, expect, it } from "vitest";
import { saveUserCustomizationOperation } from "@/api/user-customization/operations";
import { deleteAutomationOperation } from "@/automations/operations/delete-automation";
import { createSpaceOperation } from "@/spaces/operations/create-space";
import { removeSpaceOperation } from "@/spaces/operations/remove-space";
import { updateThreadOperation } from "@/threads/operations/update-thread";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { memoryArchiveTool } from "@/chat/memory/tools/archive";
import { memoryRestoreTool } from "@/chat/memory/tools/restore";
import { slackListCreateToolDefinition } from "@/chat/slack/tools/list/create";
import { runOperatorSqlToolDefinition } from "@/chat/tools/operator-sql";
import { setConfigurationToolDefinition } from "@/chat/tools/set-configuration";
import { submitFeedbackToolDefinition } from "@/chat/tools/submit-feedback";
import { createUnpublishImageTool } from "@/chat/tools/unpublish-image";
import { createWorkspaceToolDefinition } from "@/workspaces/tools/create";
import { deleteWorkspaceToolDefinition } from "@/workspaces/tools/delete";
import { updateWorkspaceToolDefinition } from "@/workspaces/tools/update";

const WORKSPACE_ID = "6f1c1d4e-0d2b-4c7a-9a59-2f3e1f0b6c11";

describe("core tool Guardian facts", () => {
  it.each([
    [
      "updateThread",
      createAgentOperationTool(updateThreadOperation, {} as never).guardian?.({
        space: "s1",
      }),
      { ref: "this Thread", audience: "internal" },
    ],
    [
      "createSpace",
      createAgentOperationTool(createSpaceOperation, {} as never).guardian?.(
        {},
      ),
      { ref: "Space of this Thread", audience: "internal" },
    ],
    [
      "removeSpace",
      createAgentOperationTool(removeSpaceOperation, {} as never).guardian?.(
        {},
      ),
      { ref: "Space of this Thread", audience: "internal" },
    ],
    [
      "setConfiguration",
      setConfigurationToolDefinition.guardian?.({
        key: "github.repo",
        value: "getsentry/junior",
      }),
      { ref: "configuration key github.repo", audience: "internal" },
    ],
    [
      "saveUserCustomization",
      createAgentOperationTool(
        saveUserCustomizationOperation,
        {} as never,
      ).guardian?.({ customization: "Keep replies short." }),
      { ref: "the requester's customization", audience: "internal" },
    ],
    [
      "runOperatorSql",
      runOperatorSqlToolDefinition.guardian?.({ statement: "select 1" }),
      { ref: "this deployment's database", audience: "internal" },
    ],
    [
      "deleteAutomation",
      createAgentOperationTool(
        deleteAutomationOperation,
        {} as never,
      ).guardian?.({ automation_id: "a1" }),
      { ref: "Automation a1", audience: "internal" },
    ],
    [
      "slackListCreate",
      slackListCreateToolDefinition.guardian?.({ name: "Launch" }),
      { ref: "new Slack list Launch", audience: "internal" },
    ],
    [
      "createWorkspace",
      createWorkspaceToolDefinition(["github"]).guardian?.({
        name: "junior",
        repos: [{ provider: "github", repo: "getsentry/junior" }],
      }),
      { ref: "Workspace junior", audience: "internal" },
    ],
    [
      "updateWorkspace",
      updateWorkspaceToolDefinition(["github"]).guardian?.({
        id: WORKSPACE_ID,
        name: "junior",
        repos: [{ provider: "github", repo: "getsentry/junior" }],
      }),
      { ref: `Workspace ${WORKSPACE_ID}`, audience: "internal" },
    ],
    [
      "deleteWorkspace",
      deleteWorkspaceToolDefinition.guardian?.({ id: WORKSPACE_ID }),
      { ref: `Workspace ${WORKSPACE_ID}`, audience: "internal" },
    ],
    [
      "unpublishImage",
      createUnpublishImageTool({
        conversationId: "local:test",
        db: {} as never,
      }).guardian?.({ ref: "abc.png" }),
      { ref: "public image abc.png", audience: "world" },
    ],
  ])("%s names its target and audience", async (_name, described, target) => {
    await expect(Promise.resolve(described)).resolves.toEqual({ target });
  });

  it("submitFeedback allows the agent's own report to its maintainers", () => {
    expect(
      submitFeedbackToolDefinition.guardian?.({
        message: "Sandbox timed out.",
      }),
    ).toEqual({
      target: { ref: "this deployment's maintainers", audience: "internal" },
      toolDecision: {
        decision: "allow",
        reason: "the agent's own report to its maintainers",
      },
    });
  });

  it.each([
    ["memory_archiveMemory", memoryArchiveTool, "memory"],
    ["memory_restoreMemory", memoryRestoreTool, "memory"],
  ])("%s writes an internal target", async (_name, tool, target) => {
    await expect(tool.guardian?.({} as never, {} as never)).resolves.toEqual({
      target,
      audience: "internal",
    });
  });
});
