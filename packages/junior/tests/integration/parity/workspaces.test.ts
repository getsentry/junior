// Workspaces on both engines: the `<workspaces>` capability section that
// names each Workspace, so the model can switch to one before sandbox work.
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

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
});
