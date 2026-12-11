// A pending switch: `switchWorkspace` returned building, and the Turn of the
// snapshot ready Event switches the sandbox before the model reads that
// Event.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { toolResults } from "../fixtures/agent-teams";
import { messageTexts } from "../fixtures/ai-gateway";
import { createEngineFixture, ENGINES, type Engine } from "../fixtures/engine";

const THREAD_TS = "1712345.000100";
const VIEWER = "viewer@example.com";

// A repository provider for Workspaces, as the GitHub plugin is.
const githubPlugin = defineJuniorPlugin({
  manifest: { name: "github", displayName: "GitHub", description: "GitHub" },
  hooks: { async workspacePrepare() {} },
});

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const switchTo = (name: string) => call("switchWorkspace", { name });
const listWorkspaces = call("listWorkspaces", {});

async function fixtureWith(engine: Engine, ...names: string[]) {
  const fixture = await createEngineFixture({
    engine,
    // The queue server takes the Workspace snapshot job on main too.
    flippable: true,
    plugins: [githubPlugin],
  });
  for (const name of names) {
    await fixture.dashboardRequest(VIEWER, "/api/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        repos: [{ provider: "github", repo: `getsentry/${name}` }],
      }),
    });
  }
  return {
    ...fixture,
    /** The snapshot of `name` is built, and its ready Event's Turn runs. */
    async snapshotReady(name: string, before?: () => void | Promise<void>) {
      await fixture.snapshotBuilt(name);
      await before?.();
      await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
      await fixture.drain();
    },
    /** The last input of each model request. */
    inputs: () =>
      fixture.model.agentPrompts().map((prompt) => messageTexts(prompt).at(-1)),
    /** The `listWorkspaces` result of the latest model request. */
    listed: () =>
      JSON.parse(toolResults(fixture.model.agentPrompts().at(-1))[0]!) as {
        active_workspace_id: string | null;
        workspaces: Array<{ id: string; name: string }>;
      },
  };
}

const idOf = (
  listed: { workspaces: Array<{ id: string; name: string }> },
  name: string,
) => listed.workspaces.find((workspace) => workspace.name === name)?.id;

describe.each(ENGINES)(
  "pending Workspace switch on %s",
  { timeout: 30_000 },
  (engine) => {
    it("switches before the model reads the snapshot ready Event", async () => {
      const fixture = await fixtureWith(engine, "relay");
      fixture.model.reply(
        switchTo("relay"),
        "Building.",
        listWorkspaces,
        "Ready.",
      );

      await fixture.mention({ text: "Set up relay.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.snapshotReady("relay");

      console.log(
        "INPUTS",
        JSON.stringify(fixture.inputs(), null, 1).slice(0, 3000),
      );
      const ready = fixture.inputs()[2];
      expect(ready).toContain(
        "<summary>Switched the sandbox to Workspace relay. Files in the old sandbox do not carry over.</summary>",
      );
      expect(ready).not.toContain("switchWorkspace");
      const listed = fixture.listed();
      expect(listed.active_workspace_id).toBe(idOf(listed, "relay"));
    });

    // Main saves the Event Message before the run, and a resumed Turn reads
    // its prompt from that Message.
    it.runIf(engine === "main")(
      "saves the outcome in the Event Message",
      async () => {
        const fixture = await fixtureWith(engine, "relay");
        fixture.model.reply(switchTo("relay"), "Building.", "Ready.");

        await fixture.mention({ text: "Set up relay.", ts: THREAD_TS });
        await fixture.drain();
        await fixture.snapshotReady("relay");

        const updates = (
          await fixture.events(fixture.conversationId(THREAD_TS))
        ).filter((event) => event.type === "message_updated");
        expect(updates.map((event) => event.payload["text"])).toEqual([
          expect.stringContaining(
            "<summary>Switched the sandbox to Workspace relay.",
          ),
        ]);
      },
    );

    it("switches only to the last requested Workspace", async () => {
      const fixture = await fixtureWith(engine, "relay", "docs");
      fixture.model.reply(
        switchTo("relay"),
        switchTo("docs"),
        "Building.",
        listWorkspaces,
        "Ready.",
      );

      await fixture.mention({ text: "Set up relay, no, docs.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.snapshotReady("relay");
      // The later call cancelled the switch to relay: its Event starts no Turn.
      expect(fixture.model.agentPrompts()).toHaveLength(3);
      await fixture.snapshotReady("docs");

      expect(fixture.inputs()[3]).toContain(
        "<summary>Switched the sandbox to Workspace docs.",
      );
      const listed = fixture.listed();
      expect(listed.active_workspace_id).toBe(idOf(listed, "docs"));
    });

    it("does not switch for a delivered Event that a later call replaced", async () => {
      const fixture = await fixtureWith(engine, "relay", "docs");
      fixture.model.reply(
        switchTo("relay"),
        "Building.",
        switchTo("docs"),
        "Building docs.",
        listWorkspaces,
        "Replaced.",
      );

      await fixture.mention({ text: "Set up relay.", ts: THREAD_TS });
      await fixture.drain();
      // The relay Event is delivered, and its Watch completed, before the
      // person asks for docs.
      await fixture.snapshotReady("relay", async () => {
        await fixture.mention({
          text: "Use docs instead.",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
      });

      const replaced = fixture
        .inputs()
        .find((input) => input?.includes("workspace_snapshot.ready"));
      expect(replaced).toContain(
        "<summary>A later switchWorkspace call replaced this switch. The sandbox did not change.</summary>",
      );
      expect(fixture.listed().active_workspace_id).toBeNull();
    });

    it("waits for a new build when the snapshot is gone at the switch", async () => {
      const fixture = await fixtureWith(engine, "relay");
      fixture.model.reply(
        switchTo("relay"),
        "Building.",
        "Still building.",
        listWorkspaces,
        "Ready.",
      );

      await fixture.mention({ text: "Set up relay.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.snapshotReady("relay", () => fixture.snapshotLost("relay"));
      expect(fixture.inputs()[2]).toContain(
        "<summary>The snapshot of Workspace relay must be built again. The sandbox did not change. A new Event reports when the snapshot is ready.</summary>",
      );
      await fixture.snapshotReady("relay");

      expect(fixture.inputs()[3]).toContain(
        "<summary>Switched the sandbox to Workspace relay.",
      );
      const listed = fixture.listed();
      expect(listed.active_workspace_id).toBe(idOf(listed, "relay"));
    });

    it("gives the model the error of a failed switch", async () => {
      const fixture = await fixtureWith(engine, "relay");
      fixture.model.reply(
        switchTo("relay"),
        "Building.",
        listWorkspaces,
        "Failed.",
      );

      await fixture.mention({ text: "Set up relay.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.snapshotReady("relay", () =>
        fixture.sandbox.failNextCreate(new Error("Sandbox quota reached")),
      );

      console.log(
        "INPUTS",
        JSON.stringify(fixture.inputs(), null, 1).slice(0, 3000),
      );
      const ready = fixture.inputs()[2];
      expect(ready).toContain(
        "<summary>The switch to Workspace relay failed. The sandbox did not change.</summary>",
      );
      expect(ready).toContain("Sandbox quota reached");
      expect(fixture.listed().active_workspace_id).toBeNull();
    });
  },
);
