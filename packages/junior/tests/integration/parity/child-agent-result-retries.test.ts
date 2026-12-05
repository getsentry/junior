// A child Turn's update when a delivery fails, on each engine: a failed
// delivery to the starter is tried again until the starter hears it once,
// and a failed delivery to another Watch does not fail the child's work.
import { describe, expect, it, vi } from "vitest";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { AGENT_RESOURCE_TYPE } from "@/chat/conversations/watch-events";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  THREAD_TS,
  calls,
  messageAgent,
  resultsIn,
  rootPrompts,
  startAgent,
} from "../../fixtures/agent-teams";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { failFirstEventInsert } from "../../fixtures/event-insert-fault";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const testApp = useAppContext();

const WATCHER_TS = "1712345.000050";

// The agent results in one request that hold `text`, one per message.
function resultsWith(prompt: AgentPrompt | undefined, text: string) {
  return (prompt ? messageTexts(prompt) : []).flatMap((message) =>
    (message.match(/<agent-result [^>]*>[^]*?<\/agent-result>/g) ?? []).filter(
      (result) => result.includes(text),
    ),
  );
}

describe.each(ENGINES)(
  "child agent result retries on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:result-starter-delivery-retries", () => {
      // Intended difference: main marks its input handled before its end
      // publishes (src/chat/runtime/turn-execution.ts:73-74), so the retry
      // that the failed end asks for has nothing to run, and the starter
      // never hears its child. Core retries the delivery.
      it("tries a failed delivery to the starter again on core; main loses it", async () => {
        // The child's end marker is the first write of its starter delivery.
        await failFirstEventInsert(
          testApp().sql,
          `new.type = 'subagent_ended'`,
        );
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("TASK-RETRIED", "RETRIED-DONE", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-RETRIED.", name: "worker" })),
          "Started.",
          ...SPARE_STEPS,
        );

        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const roots = rootPrompts(fixture.model.agentPrompts());
        const ended = (
          await fixture.events(fixture.conversationId(THREAD_TS))
        ).filter(({ type }) => type === "subagent_ended");
        const delivered = engine === "core";
        const statuses = resultsWith(roots.at(-1), "RETRIED-DONE").map(
          (result) => /status="(\w+)"/.exec(result)?.[1],
        );
        expect(statuses).toEqual(delivered ? ["done"] : []);
        expect(ended.map(({ payload }) => payload["outcome"])).toEqual(
          delivered ? ["success"] : [],
        );
      });

      it("sends the starter its child's result when a delivery to another Watch fails", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn("SECOND-DONE", "Noted.", ...SPARE_STEPS);
        fixture.model.replyIn("AGAIN-WATCHED", "SECOND-DONE", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-WATCHED", "FIRST-DONE", ...SPARE_STEPS);
        fixture.model.replyIn(
          "FOLLOW-UP",
          calls(messageAgent("worker", "AGAIN-WATCHED")),
          "Sent.",
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("WATCH-WORKER", "Watching.", ...SPARE_STEPS);
        fixture.model.reply(
          calls(startAgent({ task: "TASK-WATCHED.", name: "worker" })),
          "Started.",
          ...SPARE_STEPS,
        );
        const settle = async () => {
          await fixture.drain();
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();
        };
        await fixture.mention({ text: "WATCH-WORKER", ts: WATCHER_TS });
        await fixture.drain();
        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await settle();
        const childId: string = JSON.parse(
          resultsIn(fixture.model.agentPrompts(), PERSON_TEXT)[0]!,
        ).conversation_id;
        const watch = await fixture.watch({
          conversationId: fixture.conversationId(WATCHER_TS),
          events: [AGENT_UPDATE_EVENT_TYPE],
          expiresAtMs: Date.now() + 3_600_000,
          identifier: childId,
          intent: "Tell the person what the worker did.",
          label: "The worker",
          namespace: CORE_EVENT_NAMESPACE,
          resourceType: AGENT_RESOURCE_TYPE,
        });
        // Every delivery to the Watch fails at its lock.
        const acquireLock = fixture.state.acquireLock.bind(fixture.state);
        vi.spyOn(fixture.state, "acquireLock").mockImplementation(
          async (key, ttlMs) => {
            if (String(key).endsWith(`:lock:${watch.id}`)) {
              throw new Error("watch lock failed");
            }
            return await acquireLock(key, ttlMs);
          },
        );

        await fixture.mention({
          text: "FOLLOW-UP",
          ts: "1712345.000300",
          threadTs: THREAD_TS,
        });
        await settle();

        const prompts = fixture.model.agentPrompts();
        expect(resultsWith(rootPrompts(prompts).at(-1), "SECOND-DONE")).toEqual(
          [expect.stringMatching(/status="done"/)],
        );
        expect(
          prompts.some(
            (prompt) =>
              messageTexts(prompt).some((text) =>
                text.includes("WATCH-WORKER"),
              ) && resultsWith(prompt, "SECOND-DONE").length > 0,
          ),
        ).toBe(false);
        expect(fixture.model.takeUnexpected()).toEqual([]);
      });
    });
  },
);
