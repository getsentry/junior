// Who a Watch's creator is, on each engine, for the Turn that set it. The
// agent Guardian reads it when the Watch's Turn runs: a Watch set from a
// parent agent's brief is marked `brief`, one that a child's result or an
// Automation run sets has no creator, and a person's Turn names its Actor.
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { listWatches } from "@/chat/events/store";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { juniorConversations } from "@/db/schema";
import { useAppContext } from "../../fixtures/app-context";
import {
  calls,
  PERSON_TEXT,
  SPARE_STEPS,
  startAgent,
} from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const testApp = useAppContext();

const setTimer = (intent: string) =>
  calls({
    name: "watchTimer",
    arguments: { after_ms: 3_600_000, intent },
  });

/** Each Watch's intent and creator in one Conversation. */
async function creators(fixture: Fixture, conversationId: string) {
  const watches = await listWatches(testApp(), {
    conversationId,
    state: fixture.state,
  });
  return watches.map(({ intent, creator }) => ({ intent, creator }));
}

/** A web root that starts one child with `task`. Returns the root's id. */
async function delegateFromWeb(fixture: Fixture, task: string) {
  fixture.model.reply(
    calls(startAgent({ task, name: "checker" })),
    "Started.",
    ...SPARE_STEPS,
  );
  const rootId = await fixture.webMessage({ text: PERSON_TEXT });
  await fixture.drain();
  return rootId;
}

/** The id of the one child Conversation of `rootId`. */
async function childOf(rootId: string): Promise<string> {
  const [child] = await testApp()
    .sql.db()
    .select({ id: juniorConversations.conversationId })
    .from(juniorConversations)
    .where(eq(juniorConversations.parentConversationId, rootId));
  return child!.id;
}

describe.each(ENGINES)(
  "Watch creators on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("agent-teams:watch-creator-provenance", () => {
      it("marks a Watch that a child sets from its brief", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn(
          "TASK-TIMER",
          setTimer("CHILD-CHECK"),
          "Timer set.",
          ...SPARE_STEPS,
        );
        const rootId = await delegateFromWeb(fixture, "TASK-TIMER.");

        expect(await creators(fixture, await childOf(rootId))).toEqual([
          {
            intent: "CHILD-CHECK",
            creator: {
              actor: expect.objectContaining({ platform: "web" }),
              brief: true,
            },
          },
        ]);
      });

      it("gives a Watch that a child's result Turn sets no creator", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("CHILD-RESULT", setTimer("ROOT-CHECK"), "Noted.");
        fixture.model.replyIn("TASK-CHECK", "CHILD-RESULT", ...SPARE_STEPS);
        const rootId = await delegateFromWeb(fixture, "TASK-CHECK.");
        // A child's result reaches its parent after the Event wait.
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(await creators(fixture, rootId)).toEqual([
          { intent: "ROOT-CHECK", creator: undefined },
        ]);
      });

      it("gives an Automation run's Watch no creator", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(setTimer("RUN-CHECK"), {
          text: "",
          toolCalls: [{ name: "reply", arguments: { text: "Done." } }],
        });

        const automationId = await fixture.scheduledRunDue("Post the digest.");
        await fixture.drain();
        const [runId] = await fixture.automationRunConversations(automationId);

        expect(await creators(fixture, runId!)).toEqual([
          { intent: "RUN-CHECK", creator: undefined },
        ]);
      });
    });
  },
);
