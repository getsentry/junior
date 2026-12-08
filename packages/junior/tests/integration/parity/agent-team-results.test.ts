// What a parent of child agents gets as each child reports: its result
// input, the siblings it waits on, and the dashboard markers, on each engine.
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  THREAD_TS,
  PERSON_TEXT,
  startAgent,
  listAgents,
  messageAgent,
  executeTool,
  calls,
  SPARE_STEPS,
  promptWith,
  rootPrompts,
  resultsIn,
  delegate,
} from "../../fixtures/agent-teams";
import {
  heldReply,
  LOST_WORKER,
  messageTexts,
  type AgentPrompt,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mainRace } from "../../fixtures/engine-cases";

// Past main's work lease, and past core's lease and the sweep's stall time.
const WORKER_LEASE_GONE_SECONDS = 601;

/** The child that the root's first startAgent result names. */
function startedChild(prompt: AgentPrompt): string {
  const [first] = prompt.messages.flatMap((message) =>
    Array.isArray(message.content)
      ? message.content.flatMap((block) =>
          block["type"] === "tool_result" ? [String(block["content"])] : [],
        )
      : [],
  );
  return JSON.parse(first!).conversation_id;
}

/** The outcomes of each subagent marker in the root, by child name. */
async function markerOutcomes(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
): Promise<Record<string, unknown[][]>> {
  const markers = (
    await fixture.events(fixture.conversationId(THREAD_TS))
  ).filter(({ type }) => type.startsWith("subagent_"));
  const outcomes: Record<string, unknown[][]> = {};
  for (const { type, payload } of markers) {
    if (type !== "subagent_started") {
      continue;
    }
    const ended = markers.filter(
      (marker) =>
        marker.type === "subagent_ended" &&
        marker.payload["subagentInvocationId"] ===
          payload["subagentInvocationId"],
    );
    (outcomes[String(payload["agentName"])] ??= []).push(
      ended.map((marker) => marker.payload["outcome"]),
    );
  }
  return outcomes;
}

describe.each(ENGINES)(
  "child agent results on %s",
  { timeout: 120_000 },
  (engine) => {
    describe("agent-teams:result-done-final-text", () => {
      it("gives the parent the child's final text as its done result, in a Turn", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-RESULT.", name: "checker" })),
        );
        fixture.model.replyIn(
          "TASK-RESULT",
          { text: "EARLY-TEXT", toolCalls: [listAgents] },
          "FINAL-TEXT",
          ...SPARE_STEPS,
        );

        await run();
        // A result waits out the Event window.
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const result = promptWith(prompts, "FINAL-TEXT\n</agent-result>");
        const input = messageTexts(result!).at(-1)!;
        expect(input).toMatch(
          /^<agent-result conversation_id="agent:[^"]+" name="checker" source="child_agent" status="done"/,
        );
        expect(input).not.toContain("EARLY-TEXT");
        expect(
          prompts.filter((prompt) => promptWith([prompt], "</agent-result>")),
        ).toHaveLength(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual(["Started.", "Noted."]);
      });
    });

    describe("agent-teams:result-worker-lost", () => {
      it("tells the parent once that a child stopped when every try of its worker dies", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-LOST." })),
        );
        // Main gives up after its retries, and core after its last attempt.
        fixture.model.replyIn("TASK-LOST", ...Array(8).fill(LOST_WORKER));

        await run();
        for (let tries = 0; tries < 7; tries++) {
          // Injected fault: each try's worker died, and its lease ends.
          await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
          await fixture.heartbeat();
          await fixture.drain();
        }
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const results = fixture.model
          .agentPrompts()
          .filter((prompt) => promptWith([prompt], "</agent-result>"));
        expect(results).toHaveLength(1);
        const input = messageTexts(results[0]!).at(-1);
        expect(input).toMatch(/ status="failed"/);
        expect(input).toMatch(
          /\nThis task stopped because its worker failed repeatedly\.\n<\/agent-result>$/,
        );
      });
    });

    describe("agent-teams:lead-child-update-starts-turn", () => {
      // The engine fixture has no Lead. A Lead is a root parent, and neither
      // engine reads the parent's kind for an update.
      it("starts a root parent's Turn for a done result, with the noReply reminder", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-DONE." })),
        );
        fixture.model.replyIn("TASK-DONE", "DONE-TEXT", ...SPARE_STEPS);

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const result = promptWith(
          fixture.model.agentPrompts(),
          "DONE-TEXT\n</agent-result>",
        );
        expect(messageTexts(result!).at(-1)).toMatch(
          /<\/agent-result>\nIf this is only a status update with no news for people, end with `noReply`\./,
        );
      });
    });

    describe("agent-teams:result-still-works-is-message", () => {
      it("sends a child's final text as a message while its helper's result waits, then its result", async () => {
        // The lead ends its first Turn only once its helper's Turn has ended,
        // so the helper's result waits out its Event window in the lead's
        // inbox.
        const lead = heldReply("LEAD-STARTED");
        const { fixture, run } = await delegate(
          { engine, limits: { maxAgentDepth: 1 } },
          calls(startAgent({ task: "TASK-LEAD.", name: "lead" })),
        );
        void vi
          .waitFor(
            async () => {
              const [started] = resultsIn(
                fixture.model.agentPrompts(),
                "TASK-LEAD",
              );
              const helper = JSON.parse(started!).conversation_id;
              expect(
                (await fixture.events(helper)).map(({ type }) => type),
              ).toContain("turn_completed");
            },
            { timeout: 10_000 },
          )
          .then(() => lead.release());
        // A later request of the lead holds its earlier texts, so the newest
        // text routes first.
        fixture.model.replyIn("HELPER-DONE", "LEAD-FINAL", ...SPARE_STEPS);
        fixture.model.replyIn(
          "TASK-LEAD",
          calls(startAgent({ task: "TASK-HELPER." })),
          lead.step,
          ...SPARE_STEPS,
        );
        fixture.model.replyIn("TASK-HELPER", "HELPER-DONE", ...SPARE_STEPS);

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const rootTexts = fixture.model
          .agentPrompts()
          .filter((prompt) => promptWith([prompt], PERSON_TEXT))
          .flatMap(messageTexts);
        const updates = [
          ...new Set(
            rootTexts.flatMap((text) =>
              [
                ...text.matchAll(/<(agent-\w+) [^>]*name="lead"[^]*?<\/\1>/g),
              ].map(([tag]) => tag),
            ),
          ),
        ];
        expect(updates).toEqual([
          expect.stringMatching(
            /^<agent-message [^]*\nLEAD-STARTED\n<\/agent-message>$/,
          ),
          expect.stringMatching(
            /^<agent-result [^>]*status="done"[^]*\nLEAD-FINAL\n<\/agent-result>$/,
          ),
        ]);
      });

      // Nothing holds the lead, so its helper can end first, and the lead's
      // final text is still a message. Each run covers another end order.
      // Main can lose the helper's update between `conversation-turn.ts:789`
      // and `turn-lifecycle.ts:215`.
      it.each([1, 2, 3])(
        "sends a child's final text as a message when its helper ends first (run %i)",
        mainRace(engine),
        async () => {
          const { fixture, run } = await delegate(
            { engine, limits: { maxAgentDepth: 1 } },
            calls(startAgent({ task: "TASK-LEAD.", name: "lead" })),
          );
          // A later request of the lead holds its earlier texts, so the newest
          // text routes first.
          fixture.model.replyIn("HELPER-DONE", "LEAD-FINAL", ...SPARE_STEPS);
          fixture.model.replyIn(
            "TASK-LEAD",
            calls(startAgent({ task: "TASK-HELPER." })),
            "LEAD-STARTED",
            ...SPARE_STEPS,
          );
          fixture.model.replyIn("TASK-HELPER", "HELPER-DONE", ...SPARE_STEPS);

          await run();
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();
          await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
          await fixture.drain();

          const rootTexts = fixture.model
            .agentPrompts()
            .filter((prompt) => promptWith([prompt], PERSON_TEXT))
            .flatMap(messageTexts);
          const updates = [
            ...new Set(
              rootTexts.flatMap((text) =>
                [
                  ...text.matchAll(/<(agent-\w+) [^>]*name="lead"[^]*?<\/\1>/g),
                ].map(([tag]) => tag),
              ),
            ),
          ];
          expect(updates).toEqual([
            expect.stringMatching(
              /^<agent-message [^]*\nLEAD-STARTED\n<\/agent-message>$/,
            ),
            expect.stringMatching(
              /^<agent-result [^>]*status="done"[^]*\nLEAD-FINAL\n<\/agent-result>$/,
            ),
          ]);
        },
      );

      it("gives a child's message and its result that wait together as one message", async () => {
        // The root's Turn runs on until the child's Turn has ended, so the
        // child's message and result wait together in the root's inbox.
        const root = heldReply("Started.");
        const fixture = await createEngineFixture({ engine });
        fixture.model.replyIn(
          "TASK-WORKER",
          calls(messageAgent("parent", "WORKER-UPDATE")),
          "WORKER-DONE",
          ...SPARE_STEPS,
        );
        fixture.model.reply(
          calls(startAgent({ task: "TASK-WORKER.", name: "worker" })),
          root.step,
          ...SPARE_STEPS,
        );
        void vi
          .waitFor(
            async () => {
              const [started] = resultsIn(
                fixture.model.agentPrompts(),
                PERSON_TEXT,
              );
              const child = JSON.parse(started!).conversation_id;
              expect(
                (await fixture.events(child)).map(({ type }) => type),
              ).toContain("turn_completed");
            },
            { timeout: 10_000 },
          )
          .then(() => root.release());
        await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const last = rootPrompts(fixture.model.agentPrompts()).at(-1)!;
        const message = { ...last, messages: last.messages.slice(-1) };
        expect(messageTexts(message)).toEqual([
          expect.stringMatching(/^<agent-message [^]*\nWORKER-UPDATE\n/),
          expect.stringMatching(/^<agent-result [^]*\nWORKER-DONE\n/),
        ]);
      });
    });

    describe("agent-teams:result-waiting-on", () => {
      it("names a sibling that has not reported, and not one that has", async () => {
        const slow = heldReply(calls(listAgents));
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({ task: "TASK-FAST.", name: "fast" }),
            startAgent({ task: "TASK-SLOW.", name: "slow" }),
          ),
        );
        fixture.model.replyIn("TASK-FAST", "FAST-DONE", ...SPARE_STEPS);
        fixture.model.replyIn(
          "TASK-SLOW",
          slow.step,
          "SLOW-DONE",
          ...SPARE_STEPS,
        );
        // The slow child goes on only once the fast child's result reached
        // the root, which ends the fast child's marker first.
        const root = fixture.conversationId(THREAD_TS);
        void vi
          .waitFor(
            async () => {
              expect(
                (await fixture.events(root)).filter(
                  ({ type }) => type === "subagent_ended",
                ),
              ).toHaveLength(1);
            },
            { timeout: 10_000 },
          )
          .then(() => slow.release());

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const results = [
          ...new Set(
            rootPrompts(fixture.model.agentPrompts())
              .flatMap(messageTexts)
              .flatMap((text) =>
                [...text.matchAll(/<agent-result [^]*?<\/agent-result>/g)].map(
                  ([tag]) => tag,
                ),
              ),
          ),
        ];
        expect(results).toEqual([
          expect.stringMatching(
            /name="fast"[^>]* waiting_on="slow"[^]*FAST-DONE/,
          ),
          expect.not.stringContaining("waiting_on"),
        ]);
        expect(results[1]).toContain("SLOW-DONE");
      });

      it("names the other sibling in at most the first of two results", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({ task: "TASK-ANALYST.", name: "analyst" }),
            startAgent({ task: "TASK-AUDITOR.", name: "auditor" }),
          ),
        );
        fixture.model.replyIn("TASK-ANALYST", "ANALYST-DONE", ...SPARE_STEPS);
        fixture.model.replyIn("TASK-AUDITOR", "AUDITOR-DONE", ...SPARE_STEPS);

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        const results = [
          ...new Set(
            rootPrompts(fixture.model.agentPrompts())
              .flatMap(messageTexts)
              .flatMap((text) =>
                [...text.matchAll(/<agent-result [^]*?<\/agent-result>/g)].map(
                  ([tag]) => tag,
                ),
              ),
          ),
        ];
        expect(results).toHaveLength(2);
        expect(results[1]).not.toContain("waiting_on");
      });
    });

    describe("agent-teams:spawn-dashboard-markers", () => {
      it("starts a marker in the parent for each task, and ends it with the child's outcome", async () => {
        const { fixture, run } = await delegate(
          engine,
          calls(
            startAgent({ task: "TASK-WORKS.", name: "works" }),
            startAgent({ task: "TASK-STUCK.", name: "stuck" }),
          ),
        );
        fixture.model.replyIn("TASK-WORKS", "WORKS-DONE", ...SPARE_STEPS);
        fixture.model.replyIn(
          "TASK-STUCK",
          calls({
            name: "reportBlocked",
            arguments: { missing: "STUCK-MISSING" },
          }),
          ...SPARE_STEPS,
        );

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(await markerOutcomes(fixture)).toEqual({
          stuck: [["blocked"]],
          works: [["success"]],
        });
      });

      it("ends a stopped child's running and waiting markers as aborted", async () => {
        const child = heldReply(calls(listAgents));
        // The message waits behind the child's held Turn.
        const message = heldReply(calls(messageAgent("halt", "MORE-HALT")));
        void child.requested.then(() => message.release());
        const { fixture, run } = await delegate(
          engine,
          calls(startAgent({ task: "TASK-HALT.", name: "halt" })),
          message.step,
          calls(
            executeTool("stopAgent", (prompt) => ({
              conversation_id: startedChild(prompt),
            })),
          ),
          {
            text: () => {
              fixture.model.releaseHeld();
              return "Stopped.";
            },
          },
        );
        fixture.model.replyIn("TASK-HALT", child.step, ...SPARE_STEPS);

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(await markerOutcomes(fixture)).toEqual({
          halt: [["aborted"], ["aborted"]],
        });
      });
    });

    describe("agent-teams:child-stop-across-flip", () => {
      it("ends a stopped child's markers as aborted when the stop comes after a flip", async () => {
        const child = heldReply(calls(listAgents));
        const { fixture, run } = await delegate(
          { engine, flippable: true },
          calls(startAgent({ task: "TASK-HALT.", name: "halt" })),
          calls(
            executeTool("stopAgent", (prompt) => {
              fixture.flipEngine();
              return { conversation_id: startedChild(prompt) };
            }),
          ),
          {
            text: () => {
              fixture.model.releaseHeld();
              return "Stopped.";
            },
          },
        );
        fixture.model.replyIn("TASK-HALT", child.step, ...SPARE_STEPS);

        await run();
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect(await markerOutcomes(fixture)).toEqual({ halt: [["aborted"]] });
      });
    });
  },
);
