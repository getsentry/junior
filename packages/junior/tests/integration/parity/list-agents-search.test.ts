// A listAgents query on each engine: the matches that the caller may read,
// its team first, then its person's, with a bounded summary and a Watch
// offer for a match outside the team.
import { describe, expect, it } from "vitest";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  calls,
  delegate,
  executeTool,
  rootResults,
  startAgent,
} from "../../fixtures/agent-teams";
import { useAppContext } from "../../fixtures/app-context";
import { storeConversationMetadataFixture } from "../../fixtures/conversation-metadata";
import { ENGINES } from "../../fixtures/engine";
import { seedMcpConversation } from "../../fixtures/mcp-tools";

const testApp = useAppContext();

const OTHER_ID = "slack:CARCHIVE:1700000000.100000";
const PERSON_WORK_ID = "slack:CPERSON:1700000000.100000";
const SUMMARY = `The launch decision uses a blue rollout. ${"More detail. ".repeat(100)}`;

// Public work that another person started, a private match that the caller
// may not read, and work that the caller's person takes part in.
async function recordOtherWork() {
  const record = async (
    conversationId: string,
    title: string,
    visibility: "private" | "public",
  ) =>
    await testApp().stores.conversations.recordActivity({
      conversationId,
      destination: {
        platform: "slack",
        teamId: "T123",
        channelId: conversationId.split(":")[1]!,
      },
      nowMs: Date.now(),
      source: "slack",
      title,
      visibility,
    });
  await record(OTHER_ID, "Launch decision", "public");
  await storeConversationMetadataFixture(testApp().sql.db(), {
    conversationId: OTHER_ID,
    summary: SUMMARY,
    throughSeq: 1,
  });
  await record(
    "slack:CPRIVATE:1700000000.100000",
    "Launch decision in private",
    "private",
  );
  // It matches the query less closely than the other public match.
  await seedMcpConversation(testApp(), {
    conversationId: PERSON_WORK_ID,
    email: "alice@example.com",
    title: "Launch window and the decision log",
  });
}

describe.each(ENGINES)(
  "listAgents search on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:listagents-search", () => {
      it("finds Conversations that it may read, its team first, then its person's, and bounds a summary", async () => {
        await recordOtherWork();
        const { fixture } = await delegate(
          engine,
          calls(
            startAgent({
              task: "TASK-LAUNCH.",
              title: "Launch decision follow-up",
              kind: "thread",
            }),
          ),
          calls(
            executeTool("listAgents", () => ({ query: "launch decision" })),
          ),
        );
        fixture.model.replyIn("TASK-LAUNCH", "Follow-up done.", ...SPARE_STEPS);

        await fixture.webMessage({ text: PERSON_TEXT });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const child: string = JSON.parse(
          rootResults(prompts, 1)[0]!,
        ).conversation_id;
        const { agents } = JSON.parse(rootResults(prompts, 2)[0]!);
        expect(agents).toEqual([
          expect.objectContaining({
            relation: "child",
            conversation_id: child,
            kind: "thread",
          }),
          expect.objectContaining({
            relation: "other",
            conversation_id: PERSON_WORK_ID,
          }),
          expect.objectContaining({
            relation: "other",
            conversation_id: OTHER_ID,
            excerpt: expect.stringContaining("**launch**"),
            summary: `${SUMMARY.slice(0, 1_000)}… [${SUMMARY.length - 1_000} more characters cut. Read the conversation with searchConversationEvents.]`,
            title: "Launch decision",
            // Its updates do not reach the caller, so it offers a Watch.
            subscribable: expect.objectContaining({
              identifier: OTHER_ID,
              suggested_events: ["agent.update"],
            }),
          }),
        ]);
        expect(agents[0]).not.toHaveProperty("subscribable");
      });
    });
  },
);
