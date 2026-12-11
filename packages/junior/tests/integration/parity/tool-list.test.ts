// The tools that a root Slack Turn lists on each engine, and the tools that
// each kind of Turn disables. Core lists main's tools from main's registry.
import { describe, expect, it } from "vitest";
import {
  calls,
  delegate,
  SPARE_STEPS,
  startAgent,
} from "../../fixtures/agent-teams";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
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

/** The disabled-tools block of the Turn context in a request's latest input. */
function disabledTools(prompt: AgentPrompt): string | undefined {
  const context = messageTexts(prompt)
    .filter((text) => text.includes("<runtime-turn-context>"))
    .at(-1);
  return /<disabled-tools>\n[\s\S]*?\n<\/disabled-tools>/.exec(
    context ?? "",
  )?.[0];
}

const disabled = (...lines: string[]) =>
  [
    "<disabled-tools>",
    "These tools are disabled in this Turn. Do not call them.",
    ...lines,
    "</disabled-tools>",
  ].join("\n");

const REPLY = "- `reply`: This Turn cannot send a `reply`.";
const REPORT_BLOCKED =
  "- `reportBlocked`: This Turn cannot send a blocked report.";
const SLACK_SEARCH =
  "- `slackPublicSearch`: Slack gives a search token only for a new message or mention.";

describe.each(ENGINES)("tool list on %s", { timeout: 30_000 }, (engine) => {
  describe("tools-guardian:turn-tool-limits", () => {
    it("disables each tool that the Turn's sender and kind cannot use, with its reason", async () => {
      const { fixture, run } = await delegate(
        engine,
        calls(startAgent({ task: "TASK-LIMITS." })),
      );
      fixture.model.replyIn("TASK-LIMITS", "CHILD-DONE", ...SPARE_STEPS);
      await run();
      fixture.model.reply("Web.");
      await fixture.webMessage({ text: "hello" });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      const child = prompts.find((prompt) =>
        messageTexts(prompt).some((text) => text.includes("TASK-LIMITS.")),
      )!;
      expect({
        slack: disabledTools(prompts[0]!),
        child: disabledTools(child),
        web: disabledTools(prompts.at(-1)!),
      }).toEqual({
        slack: disabled(REPLY, REPORT_BLOCKED, SLACK_SEARCH),
        // Every Turn lists the same tools, so a fork reads its source's cache.
        child: disabled(
          "- `createAutomation`, `searchAutomations`, `updateAutomation`, `deleteAutomation`, `runAutomationNow`, `listAutomationVersions`, `activateAutomationVersion`: It needs a Turn that a person started.",
          "- `joinConversation`: Only a person&apos;s Turn can join a conversation.",
          "- `leaveConversation`: Only a person&apos;s Turn can leave a conversation.",
          "- `moveConversationToSpace`: Only a person&apos;s request moves a conversation to a Space.",
          "- `setConversationSpaceRoot`: Only a person&apos;s request makes or removes a Space.",
          "- `updateSpace`: Only a person&apos;s request changes a Space.",
          "- `setConfiguration`: Only a person&apos;s request changes configuration.",
          REPLY,
          "- `noReply`: An agent&apos;s Turn reports to its parent with its final text.",
          SLACK_SEARCH,
          "- `slackCanvasCreate`, `addReaction`: This Turn answers in its Conversation and posts nothing to Slack.",
          "- `askUserQuestion`, `searchInboxItems`, `updateInboxItem`: A child agent cannot use the Inbox. Use reportBlocked to tell the parent agent what needs a person.",
          "- `memory_createMemory`, `memory_archiveMemory`, `memory_restoreMemory`: Only a person&apos;s message in a public Conversation can write memory.",
        ),
        web: disabled(
          "- `setConfiguration`: This conversation has no Slack channel or Space, so it has no configuration to change.",
          REPLY,
          REPORT_BLOCKED,
        ),
      });
    });
  });

  describe("tools-guardian:no-mcp-tools-without-providers", () => {
    it("lists no MCP tools when the deployment has no MCP provider", async () => {
      const tools = await listedTools(engine);

      expect(tools).not.toContain("searchMcpTools");
      expect(tools).not.toContain("callMcpTool");
    });
  });
});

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
          "viewImage",
          "loadAttachment",
          "sendFiles",
          "reportProgress",
        ]),
      );
    });
  },
);
