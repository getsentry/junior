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
    agentName: "Junior",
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
      body: "Triaged.\n\n---\n\nAction taken by Junior via [automation `evt_1`](https://junior.test/automations/evt_1) · Run ID `run_1` · [View Session](https://junior.test/conversations/c1)",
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
      description:
        "Action taken by Junior · [View Session](https://junior.test/conversations/c1)",
    });
  });

  it("adds the footer once", async () => {
    const owner: PluginWorkOwner = {
      kind: "person",
      actor: { platform: "local", userId: "u1", fullName: "Alex" },
    };
    const first = await run(
      "save_issue",
      { team: "ENG", title: "Bug", description: "Broken." },
      owner,
    );
    expect(first).toEqual({
      team: "ENG",
      title: "Bug",
      description:
        "Broken.\n\n---\n\nAction taken by Junior via **Alex** · [View Session](https://junior.test/conversations/c1)",
    });
    await expect(run("save_issue", first!, owner)).resolves.toBeUndefined();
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
