// Workspaces on both engines: the `<workspaces>` capability section that
// names each Workspace, so the model can switch to one before sandbox work,
// and the Workspace tools.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { toolResults } from "../../fixtures/agent-teams";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";

const THREAD_TS = "1712345.000100";
const VIEWER = "viewer@example.com";

const createDocsWorkspace = async (
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
) =>
  await fixture.dashboardRequest(VIEWER, "/api/workspaces", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "docs",
      repos: [{ provider: "github", repo: "getsentry/docs" }],
    }),
  });

// A repository provider for Workspaces, as the GitHub plugin is.
const githubPlugin = defineJuniorPlugin({
  manifest: { name: "github", displayName: "GitHub", description: "GitHub" },
  hooks: { async workspacePrepare() {} },
});

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const searchWorkspaceTools = call("searchTools", {
  query: "",
  source: "workspaces",
});
const RELAY = {
  name: "relay",
  repos: [{ provider: "github", repo: "getsentry/relay" }],
};

/** The latest tool result of each model request after the first. */
const resultsOf = (fixture: Awaited<ReturnType<typeof createEngineFixture>>) =>
  fixture.model
    .agentPrompts()
    .slice(1)
    .map((prompt) => String(toolResults(prompt)[0]));

const workspacesSections = (texts: string[]) =>
  texts.flatMap(
    (text) =>
      text.match(/<workspaces>\nNamed Sandbox[\s\S]*?<\/workspaces>/g) ?? [],
  );

describe.each(ENGINES)("Workspaces on %s", { timeout: 30_000 }, (engine) => {
  describe("model-prompt:workspaces-section", () => {
    it("names a Workspace that exists at the first Turn in the system prompt", async () => {
      const fixture = await createEngineFixture({ engine });
      await createDocsWorkspace(fixture);
      fixture.model.reply("Done.");

      await fixture.mention({ text: "first", ts: THREAD_TS });
      await fixture.drain();

      const [first] = fixture.model.agentPrompts();
      expect(workspacesSections([first!.system])).toEqual([
        expect.stringContaining("- docs: getsentry/docs"),
      ]);
      expect(workspacesSections(messageTexts(first!))).toEqual([]);
    });

    it("names a Workspace created after the first Turn once, in the next Turn", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("First.", "Second.", "Third.");

      await fixture.mention({ text: "first", ts: THREAD_TS });
      await fixture.drain();
      await createDocsWorkspace(fixture);
      await fixture.mention({
        text: "second",
        threadTs: THREAD_TS,
        ts: "1712345.000200",
      });
      await fixture.drain();
      await fixture.mention({
        text: "third",
        threadTs: THREAD_TS,
        ts: "1712345.000300",
      });
      await fixture.drain();

      const [first, second, third] = fixture.model.agentPrompts();
      expect(workspacesSections([first!.system])).toEqual([]);
      expect(workspacesSections(messageTexts(first!))).toEqual([]);
      const added = workspacesSections(messageTexts(second!));
      expect(added).toHaveLength(1);
      expect(added[0]).toContain("- docs: getsentry/docs");
      // The next Turn replays that section and adds no second one.
      expect(workspacesSections(messageTexts(third!))).toEqual(added);
    });
  });

  describe("tools-guardian:workspace-tools-contract", () => {
    it("lists the Workspace write tools only with a Workspace provider", async () => {
      const toolNames = async (plugins = [githubPlugin]) => {
        const fixture = await createEngineFixture({ engine, plugins });
        fixture.model.reply(searchWorkspaceTools, "Done.");
        await fixture.mention({ text: "Add a Workspace.", ts: THREAD_TS });
        await fixture.drain();
        return resultsOf(fixture)[0];
      };

      const withProvider = await toolNames();
      const withoutProvider = await toolNames([]);

      for (const name of [
        "createWorkspace",
        "updateWorkspace",
        "deleteWorkspace",
      ]) {
        expect(withProvider).toContain(name);
        expect(withoutProvider).not.toContain(name);
      }
    });

    it("creates a Workspace after review, lists it, and switches to it with building state", async () => {
      const reviews = mockGuardianModel(["allow"]);
      const fixture = await createEngineFixture({
        engine,
        // The queue server takes the Workspace snapshot job on main too.
        flippable: true,
        plugins: [githubPlugin],
      });
      fixture.model.reply(
        call("executeTool", { tool_name: "createWorkspace", arguments: RELAY }),
        call("listWorkspaces", {}),
        call("switchWorkspace", { name: "relay" }),
        call("switchWorkspace", { name: "missing" }),
        "Done.",
      );

      await fixture.mention({ text: "Set up relay.", ts: THREAD_TS });
      await fixture.drain();

      const [created, listed, switched, missing] = resultsOf(fixture);
      expect(reviews).toEqual([
        expect.objectContaining({
          action: expect.objectContaining({ input: RELAY }),
        }),
      ]);
      expect(JSON.parse(created!)).toMatchObject({
        workspace: { name: "relay" },
      });
      expect(JSON.parse(listed!)).toMatchObject({
        active_workspace_id: null,
        workspaces: [
          {
            name: "relay",
            repos: [
              {
                provider: "github",
                repo: "getsentry/relay",
                checkout_path: "repos/relay",
              },
            ],
          },
        ],
      });
      expect(JSON.parse(switched!)).toMatchObject({
        workspace: { name: "relay" },
        status: "building",
        subscription: {
          events: ["workspace_snapshot.ready", "workspace_snapshot.failed"],
        },
      });
      expect(missing).toBe(
        "Workspace not found: missing. Use listWorkspaces to find its name.",
      );
    });
  });
});
