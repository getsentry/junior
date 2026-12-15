// The tools that a root Slack Turn lists on each engine, and the tools that
// each kind of Turn disables. Core lists main's tools from main's registry.
import { describe, expect, it } from "vitest";
import {
  callEach,
  calls,
  delegate,
  disabledResults,
  PERSON_TEXT,
  promptWith,
  SPARE_STEPS,
  startAgent,
} from "../../fixtures/agent-teams";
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

const REPLY = "This Turn cannot send a `reply`.";
const REPORT_BLOCKED = "This Turn cannot send a blocked report.";
const SLACK_SEARCH =
  "Slack gives a search token only for a new message or mention.";
const PERSON_TURN = "It needs a Turn that a person started.";
const POSTS_NOTHING =
  "This Turn answers in its Thread and posts nothing to Slack.";
const NO_INBOX =
  "A child agent cannot use the Inbox. Use reportBlocked to tell the parent agent what needs a person.";
const MEMORY = "Only a person's message in a public Thread can write memory.";

// Each tool that a child cannot use, with the reason that its call returns.
// The calls have no arguments, so each refusal comes before the argument
// check.
const NO_REPLY = "An agent's Turn reports to its parent with its final text.";
const CHILD_DIRECT = {
  slackPublicSearch: SLACK_SEARCH,
  askUserQuestion: NO_INBOX,
};
const CHILD_DEFERRED = {
  createAutomation: PERSON_TURN,
  activateAutomationVersion: PERSON_TURN,
  joinConversation: "Only a person's Turn can join a conversation.",
  leaveConversation: "Only a person's Turn can leave a conversation.",
  moveConversationToSpace:
    "Only a person's request moves a conversation to a Space.",
  setConversationSpaceRoot: "Only a person's request makes or removes a Space.",
  updateSpace: "Only a person's request changes a Space.",
  setConfiguration: "Only a person's request changes configuration.",
  detachFromSlack:
    "Only a person's request detaches a conversation from Slack.",
  slackCanvasCreate: POSTS_NOTHING,
  addReaction: POSTS_NOTHING,
  searchInboxItems: NO_INBOX,
  updateInboxItem: NO_INBOX,
  memory_createMemory: MEMORY,
};

describe.each(ENGINES)("tool list on %s", { timeout: 30_000 }, (engine) => {
  describe("tools-guardian:turn-tool-limits", () => {
    it("disables each tool that the Turn's sender and kind cannot use, with its reason", async () => {
      const { fixture, run } = await delegate(
        engine,
        // An answer tool must be the only call of its step.
        callEach(["reportBlocked"]),
        callEach(["reply"]),
        callEach(["slackPublicSearch"]),
        calls(startAgent({ task: "TASK-LIMITS." })),
      );
      fixture.model.replyIn(
        "TASK-LIMITS",
        callEach(Object.keys(CHILD_DIRECT), Object.keys(CHILD_DEFERRED)),
        callEach(["noReply"]),
        callEach(["reply"]),
        "CHILD-DONE",
        ...SPARE_STEPS,
      );
      await run();
      fixture.model.replyIn(
        "hello",
        callEach(["reportBlocked"]),
        callEach(["reply"]),
        callEach([], ["setConfiguration"]),
        "Web.",
      );
      await fixture.webMessage({ text: "hello" });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      // The tools that the requests of one Thread refused.
      const refused = (text: string, not?: string) =>
        Object.assign(
          {},
          ...prompts
            .filter(
              (prompt) =>
                promptWith([prompt], text) &&
                !(not && promptWith([prompt], not)),
            )
            .map(disabledResults),
        );
      expect({
        slack: refused(PERSON_TEXT),
        child: refused("TASK-LIMITS.", PERSON_TEXT),
        web: refused("hello"),
      }).toEqual({
        slack: {
          reply: REPLY,
          reportBlocked: REPORT_BLOCKED,
          slackPublicSearch: SLACK_SEARCH,
        },
        // Every Turn lists the same tools, so a fork reads its source's cache.
        child: {
          ...CHILD_DIRECT,
          ...CHILD_DEFERRED,
          noReply: NO_REPLY,
          reply: REPLY,
        },
        web: {
          setConfiguration:
            "This conversation has no Slack channel or Space, so it has no configuration to change.",
          reply: REPLY,
          reportBlocked: REPORT_BLOCKED,
        },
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
