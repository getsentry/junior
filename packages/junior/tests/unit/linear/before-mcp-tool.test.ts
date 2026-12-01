import { describe, expect, it } from "vitest";
import { linearPlugin } from "../../../../junior-linear/src/index.js";
import type {
  BeforeMcpToolHookContext,
  PluginWorkOwner,
} from "@sentry/junior-plugin-api";

const footer = linearPlugin().hooks!.beforeMcpTool!;

async function run(
  name: string,
  args: Record<string, unknown>,
  owner?: PluginWorkOwner,
) {
  return await footer({
    conversationLink: { url: "https://junior.test/conversations/c1" },
    resolveWorkOwner: async () => owner,
    tool: { arguments: args, name },
  } as BeforeMcpToolHookContext);
}

describe("Linear request footer", () => {
  it("names the automation run that created a comment", async () => {
    await expect(
      run(
        "save_comment",
        { issueId: "ENG-1", body: "Triaged." },
        {
          kind: "system",
          name: "automation",
          id: "evt_1",
          runId: "run_1",
          url: "https://junior.test/automations/evt_1",
        },
      ),
    ).resolves.toEqual({
      issueId: "ENG-1",
      body: "Triaged.\n\n---\n\nvia [automation `evt_1`](https://junior.test/automations/evt_1) · Run ID `run_1` · [View Session](https://junior.test/conversations/c1)",
    });
  });

  it("never publishes a raw Slack user id", async () => {
    await expect(
      run(
        "save_issue",
        { team: "ENG", title: "Bug" },
        { kind: "person", actor: { platform: "local", userId: "U12345ABC" } },
      ),
    ).resolves.toEqual({
      team: "ENG",
      title: "Bug",
      description: "[View Session](https://junior.test/conversations/c1)",
    });
  });

  it("keeps a template body and the text of edits", async () => {
    await expect(
      run("save_issue", { team: "ENG", template: "Bug report" }),
    ).resolves.toBeUndefined();
    await expect(
      run("save_issue", { id: "ENG-1", description: "New text" }),
    ).resolves.toBeUndefined();
    await expect(
      run("save_comment", { id: "c1", body: "Edited" }),
    ).resolves.toBeUndefined();
    await expect(run("save_project", { name: "P" })).resolves.toBeUndefined();
  });
});
