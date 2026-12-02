// The tools that a root Slack Turn lists on each engine. Core lists main's
// tools from main's registry, less those that core cannot run yet.
import { describe, expect, it } from "vitest";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

async function listedTools(engine: Engine): Promise<string[]> {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply("Done.");
  await fixture.mention({ text: "check the deploy", ts: "1712345.000100" });
  await fixture.drain();
  return fixture.model.agentPrompts()[0]!.tools.map(({ name }) => name);
}

describe.each(ENGINES)("tool list on %s", { timeout: 30_000 }, (engine) => {
  describe("tools-guardian:no-mcp-tools-without-providers", () => {
    it("lists no MCP tools when the deployment has no MCP provider", async () => {
      const tools = await listedTools(engine);

      expect(tools).not.toContain("searchMcpTools");
      expect(tools).not.toContain("callMcpTool");
    });
  });
});

// What core does not run yet, in main's order: the progress status, image
// input, attachments, child agents, files and Code Mode.
const NOT_ON_CORE = [
  "reportProgress",
  "viewImage",
  "loadAttachment",
  "startAgent",
  "messageAgent",
  "sendFiles",
  "codemode",
];
const LISTED_NOT_ON_CORE: Record<Engine, string[]> = {
  main: NOT_ON_CORE,
  core: [],
};

describe.each(ENGINES)(
  "main's registry on %s",
  { timeout: 30_000 },
  (engine) => {
    it("lists main's watch, Workspace, Slack and Inbox tools", async () => {
      const tools = await listedTools(engine);

      expect(tools).toEqual(
        expect.arrayContaining([
          "watchTimer",
          "watchEvents",
          "listWorkspaces",
          "switchWorkspace",
          "slackThreadRead",
          "userLookup",
          "slackChannelListMessages",
          "askUserQuestion",
        ]),
      );
      expect(tools.filter((name) => NOT_ON_CORE.includes(name))).toEqual(
        LISTED_NOT_ON_CORE[engine],
      );
    });
  },
);
