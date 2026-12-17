import { createWebSource } from "@sentry/junior-plugin-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDispatchThreadId,
  getDispatchRecord,
  getDispatchTurnId,
  listPendingDispatchMailboxAppends,
} from "@/chat/agent-dispatch/store";
import { recoverPendingDispatchMailboxAppends } from "@/chat/agent-dispatch/heartbeat";
import { enqueueAgentDispatch } from "@/chat/agent-dispatch/work";
import { FUNCTION_TIMEOUT_BUFFER_SECONDS } from "@/config/function-duration";
import { runWithTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import { saveTurnCheckpoint } from "@/chat/task-execution/checkpoint";
import { THREAD_WORK_MAX_RETRIES } from "@/chat/task-execution/store";
import {
  createThreadWorkHarness,
  createThreadWorkQueueTestAdapter,
  runHeartbeatAfterLeasesExpire,
} from "../fixtures/thread-work";
import { processThreadQueueMessage } from "@/chat/task-execution/vercel-callback";
import { getTurnRecord } from "@/chat/task-execution/turn-cursor";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { resetSlackApiMockState } from "../msw/handlers/slack-api";
import {
  createModelAgentRunner,
  neverRunAgentRunner,
} from "../fixtures/agent-runner";
import { createModelStream } from "../fixtures/model-stream";
import {
  agentDispatchTestDestination as destination,
  createAgentDispatchTestRecord as createDispatch,
} from "../fixtures/agent-dispatch";
import { useAppContext } from "../fixtures/app-context";
import { useMainTurnEngine } from "../fixtures/main-turn-engine";

useMainTurnEngine();

const testApp = useAppContext();

vi.hoisted(() => {
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
});

describe("agent dispatch recovery", () => {
  beforeEach(async () => {
    resetSlackApiMockState();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("projects a failed turn's diagnostic and runs a turn again after a thrown error", async () => {
    const dispatch = await createDispatch(testApp(), "model-failure-detail");
    const agentRunner = createModelAgentRunner(
      testApp(),
      createModelStream([
        {
          type: "error",
          errorMessage: "Model provider quota exhausted",
        },
        {
          type: "toolCall",
          name: "reply",
          arguments: { text: "Recovered digest" },
        },
      ]),
    );
    const runAgent = vi.spyOn(agentRunner, "run");
    const { queue, run, runtime, state } = await createThreadWorkHarness(
      testApp(),
      agentRunner,
    );
    await expect(
      runtime.runDispatchTurn(dispatch, {
        ack: vi.fn(async () => {}),
      }),
    ).resolves.toMatchObject({
      errorMessage: "Model provider quota exhausted",
      outcome: "failed",
    });
    expect(slackApiOutbox.messages()).toEqual([]);
    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      status: "pending",
    });
    await expect(
      getTurnRecord(
        testApp(),
        getDispatchThreadId(dispatch),
        getDispatchTurnId(dispatch.id),
      ),
    ).resolves.toMatchObject({
      dispatchOutcome: "failed",
      errorMessage: "Model provider quota exhausted",
    });

    const unresumable = await createDispatch(testApp(), "resume-failure");
    await saveTurnCheckpoint(testApp(), {
      maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
      threadId: getDispatchThreadId(unresumable),
      dispatchId: unresumable.id,
      messages: [
        {
          role: "user",
          content: unresumable.input,
          timestamp: unresumable.createdAtMs,
        },
      ],
      mode: "paused",
      reason: "yield",
      sliceId: 1,
      source: createWebSource(getDispatchThreadId(unresumable)),
      turnId: getDispatchTurnId(unresumable.id),
    });
    const interrupted = await createDispatch(testApp(), "thrown-error");
    runAgent.mockRejectedValueOnce(new Error("Sandbox setup failed"));

    for (const replayed of [dispatch, unresumable, interrupted]) {
      await enqueueAgentDispatch(testApp(), replayed, { queue, state });
    }
    let deliveries = 0;
    while (queue.hasQueuedMessages()) {
      deliveries += 1;
      if (deliveries > 6) {
        throw new Error("Dispatch queue did not drain");
      }
      await processThreadQueueMessage(testApp(), queue.takeMessage(), {
        queue,
        run,
      });
    }

    expect(deliveries).toBe(4);
    expect(runAgent).toHaveBeenCalledTimes(3);
    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      errorMessage: "Model provider quota exhausted",
      status: "failed",
    });
    await expect(
      getDispatchRecord(testApp(), unresumable.id),
    ).resolves.toMatchObject({
      status: "failed",
    });
    await expect(
      getDispatchRecord(testApp(), interrupted.id),
    ).resolves.toMatchObject({
      status: "completed",
    });
  });

  it("resumes dispatch work after a timeout and ends it at its reply", async () => {
    const dispatch = await createDispatch(
      testApp(),
      "resume",
      {
        type: "user",
        userId: "U123",
        allowedWhen: "scheduled-automation",
        taskId: "task-123",
        binding: {
          type: "scheduled-automation",
          plugin: "scheduler",
          taskId: "task-123",
          signature: "v1=test",
        },
      },
      { kind: "scheduled_automation" },
      { label: "Scheduled automation", detail: "Weekly" },
      "Post the scheduled digest.",
      [
        {
          action: "send_message",
          destination: { ...destination, threadTs: "1700000000.000300" },
        },
      ],
      { ...destination, threadTs: "1700000000.000300" },
    );
    const agentRunner = createModelAgentRunner(
      testApp(),
      createModelStream([
        { type: "toolCall", name: "systemTime", arguments: {} },
        { type: "text", text: "Timed out", waitFor: "abort" },
        {
          type: "toolCall",
          name: "reply",
          arguments: { text: "Resumed scheduled digest" },
        },
        {
          type: "toolCall",
          name: "reply",
          arguments: { text: "Replaced scheduled digest" },
        },
      ]),
    );
    const runAgent = vi.spyOn(agentRunner, "run");
    const { queue, run, state } = await createThreadWorkHarness(
      testApp(),
      agentRunner,
    );

    const requestBudgetMs =
      (testApp().config.functionMaxDurationSeconds -
        FUNCTION_TIMEOUT_BUFFER_SECONDS) *
      1000;

    await enqueueAgentDispatch(testApp(), dispatch, { queue, state });
    let deliveries = 0;
    while (queue.hasQueuedMessages()) {
      deliveries += 1;
      if (deliveries > 5) {
        throw new Error("Dispatch continuation queue did not drain");
      }
      await runWithTurnRequestDeadline(
        testApp(),
        async () =>
          await processThreadQueueMessage(testApp(), queue.takeMessage(), {
            queue,
            run,
            softYieldAfterMs: deliveries === 2 ? 0 : undefined,
          }),
        deliveries === 1 ? Date.now() - requestBudgetMs + 2_500 : Date.now(),
      );
    }

    expect(slackApiOutbox.messages()).toHaveLength(1);
    expect(slackApiOutbox.messages()[0]?.params).toMatchObject({
      text: "Resumed scheduled digest\n\nScheduled automation · Weekly",
      thread_ts: "1700000000.000300",
    });
    await expect(
      getTurnRecord(
        testApp(),
        `agent-dispatch:${dispatch.id}`,
        `dispatch:${dispatch.id}`,
      ),
    ).resolves.toMatchObject({
      dispatchOutcome: "completed",
      resultMessageId: expect.any(String),
      state: "completed",
    });
    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      resultMessageTs: expect.any(String),
      status: "completed",
    });
    expect(deliveries).toBe(2);
    expect(runAgent).toHaveBeenCalledTimes(2);
    const resumedRun = runAgent.mock.calls[1]?.[0];
    expect(resumedRun).toMatchObject({
      actor: dispatch.actor,
      credentialContext: {
        actor: dispatch.actor,
        subject: dispatch.credentialSubject,
      },
      dispatch: {
        id: dispatch.id,
        plugin: dispatch.plugin,
        replyAttribution: dispatch.replyAttribution,
      },
      location: { threadTs: "1700000000.000300" },
      source: { kind: "scheduled_automation" },
      surface: "api",
    });
    expect(resumedRun?.instruction.text).toBe(dispatch.input);
    expect(resumedRun?.instruction.context).toBeUndefined();
  });

  it("fails the dispatch when every try of its worker is killed", async () => {
    vi.useFakeTimers({
      now: 1_800_000_000_000,
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    const dispatch = await createDispatch(testApp(), "killed-worker");
    const { killWorker, queue, state } = await createThreadWorkHarness(
      testApp(),
      neverRunAgentRunner(),
    );

    await enqueueAgentDispatch(testApp(), dispatch, { queue, state });
    for (let tries = 1; tries <= THREAD_WORK_MAX_RETRIES; tries++) {
      await killWorker(queue.takeMessageFor(getDispatchThreadId(dispatch)));
      await runHeartbeatAfterLeasesExpire(testApp(), queue);
    }

    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      errorMessage: "Dispatch work stopped after repeated failed attempts.",
      status: "failed",
    });
  });

  it("repairs a pending mailbox append without owning execution recovery", async () => {
    const dispatch = await createDispatch(testApp(), "mailbox-append-repair");
    const queue = createThreadWorkQueueTestAdapter();
    const nowMs = Date.now();
    await expect(
      listPendingDispatchMailboxAppends(testApp()),
    ).resolves.toContain(dispatch.id);

    await recoverPendingDispatchMailboxAppends(testApp(), {
      threadWorkQueue: queue,
      nowMs,
    });

    expect(queue.sentRecords()).toEqual([
      {
        threadId: `agent-dispatch:${dispatch.id}`,
        idempotencyKey: `agent-dispatch:${dispatch.id}`,
      },
    ]);
    await expect(
      listPendingDispatchMailboxAppends(testApp()),
    ).resolves.not.toContain(dispatch.id);
    await expect(
      getDispatchRecord(testApp(), dispatch.id),
    ).resolves.toMatchObject({
      status: "pending",
    });
  });
});
