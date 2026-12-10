import { afterEach, describe, expect, it, vi } from "vitest";
import {
  conversationChildAgentsReportSchema,
  conversationEventPageSchema,
  conversationOutlineSchema,
} from "@/api/schema";
import { spawnChildAgent } from "@/chat/child-agents/create";
import {
  getAgentReplyMessageId,
  getParentMessageId,
} from "@/chat/child-agents/ids";
import { enqueueStarterUpdate } from "@/chat/child-agents/result";
import { withSenderActors } from "@/chat/child-agents/sender-actors";
import { createEventInboundMessage } from "@/chat/events/notification";
import {
  getCurrentSystemPrompt,
  getCurrentTools,
  type Context,
} from "@earendil-works/pi-ai";
import { stopConversationAndChildAgents } from "@/conversations/stop";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import { EVENT_MESSAGE_AUTHOR, EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { createListAgentsTool } from "@/chat/tools/runtime/list-agents";
import { createStopAgentTool } from "@/chat/tools/runtime/stop-agent";
import {
  appendAndEnqueueInboundMessage,
  CONVERSATION_WORK_MAX_RETRIES,
  getConversationWorkState,
} from "@/chat/task-execution/store";
import { loadConversationProjection } from "@/conversations/projection";
import { buildDeterministicTurnId } from "@/chat/state/turn-id";
import { getTurnRecord } from "@/chat/task-execution/turn-cursor";
import { createConversationWorkHarness } from "../fixtures/conversation-work";
import { createModelAgentRunner } from "../fixtures/agent-runner";
import { createModelStream } from "../fixtures/model-stream";
import { mockGuardianAllows } from "../fixtures/guardian-model";
import { createEventSource } from "@sentry/junior-plugin-api";
import { getCurrentConversationPrivacy } from "@/chat/conversation-privacy";
import {
  spawnInput,
  parentConversationId,
  slackDestination,
  slackSpawnInput,
  slackParentConversationId,
  prepareParentConversation,
  prepareSlackParentConversation,
  expectNoMessageRewrites,
  loadMessageEvents,
  loadTurnEvents,
  loadSubagentEvents,
  prepareForkParentHistory,
  prepareSummarizedHistory,
  upkeepPlugins,
} from "../fixtures/child-agents";
import { signedInJuniorApi } from "../fixtures/viewer-api";
import { recordTurnStart } from "../fixtures/turn-start";
import { loadTurnStart } from "@/conversations/turn-lifecycle";
import { savedTurnMessages } from "@/chat/task-execution/turn-membership";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

const testApp = useAppContext();

/** The Turn that a child's first parent task runs in. */
function parentTaskTurnId(parentId: string, idempotencyKey: string) {
  return buildDeterministicTurnId(getParentMessageId(parentId, idempotencyKey));
}

describe("child agent task work", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
  });

  it("reads the root Location and visibility, sends only the final text to the parent, and keeps one prompt on every path", async () => {
    const { conversationStore, fixture } =
      await prepareSlackParentConversation(testApp());
    let observedVisibility: ReturnType<typeof getCurrentConversationPrivacy>;
    const modelContexts: Context[] = [];
    const laterReply = (text: string) => ({
      type: "text" as const,
      text,
      onRequest: (context: Context) => modelContexts.push(context),
    });
    const agentRunner = createModelAgentRunner(
      testApp(),
      createModelStream([
        {
          type: "text",
          text: "Durable child result",
          onRequest: (context) => {
            observedVisibility = getCurrentConversationPrivacy();
            modelContexts.push(context);
          },
        },
        laterReply("Watch Event result"),
        laterReply("Helper result"),
      ]),
      {
        bindMessageAgent: (childRun) =>
          bindMessageAgent(testApp(), childRun, { queue: () => queue }),
        bindSpawnAgent: (childRun) =>
          bindSpawnAgent(testApp(), childRun, {
            maxAgentDepth: testApp().config.bot.maxAgentDepth,
            queue: () => queue,
          }),
      },
    );
    const run = vi.spyOn(agentRunner, "run");
    const { process, queue, state } = await createConversationWorkHarness(
      testApp(),
      agentRunner,
    );
    try {
      const { childConversationId } = await spawnChildAgent(
        testApp(),
        {
          ...slackSpawnInput,
          idempotencyKey: "execute-1",
          parentToolCallId: "execute-1",
          parentTurnId: "parent-turn",
        },
        { conversationStore, queue, state },
        2_000,
      );
      const taskMessageId = getParentMessageId(
        slackParentConversationId,
        "execute-1",
      );
      const turnId = buildDeterministicTurnId(taskMessageId);
      const child = await conversationStore.get({
        conversationId: childConversationId,
      });
      // The child stores the root's Location and Destination. Only a root
      // delivers to them.
      expect(child).toMatchObject({
        destination: slackDestination,
        location: {
          provider: "slack",
          teamId: "T123",
          channelId: "C123",
          threadTs: "1712345.0001",
        },
        parentConversationId: slackParentConversationId,
        visibility: "public",
      });
      expect(child).not.toHaveProperty("sessionSource");
      const queueMessage = queue.takeMessageFor(childConversationId);

      await expect(process(queueMessage)).resolves.toMatchObject({
        status: "completed",
      });
      await expect(process(queueMessage)).resolves.toMatchObject({
        status: "no_work",
      });

      // The parent gets the final text once, even after redelivery, as its
      // completed result.
      const parentWork = await getConversationWorkState({
        conversationId: slackParentConversationId,
        state,
      });
      expect(parentWork?.messages).toEqual([
        expect.objectContaining({
          delivery: "defer",
          inboundMessageId: expect.stringMatching(
            `^${getAgentReplyMessageId(childConversationId, turnId)}`,
          ),
          input: expect.objectContaining({
            metadata: expect.objectContaining({
              kind: "event",
              event: expect.objectContaining({
                eventType: "agent.update",
                identifier: childConversationId,
                namespace: "junior",
              }),
              // The reply stores who sent it, so no reader parses its id.
              sender: { conversationId: childConversationId, turnId },
            }),
            // A root parent's Turn can end with `noReply`, so a done result
            // reminds it that a status update needs no reply.
            text: expect.stringMatching(
              /^<agent-result [^>]*status="done">\n[\s\S]*\nDurable child result\n<\/agent-result>\n[\s\S]*end with `noReply`\.[\s\S]*$/,
            ),
          }),
          source: "event",
        }),
      ]);
      expect(
        queue
          .sentRecords()
          .filter(
            (record) => record.conversationId === slackParentConversationId,
          ),
      ).toHaveLength(1);
      await expect(
        loadSubagentEvents(testApp(), slackParentConversationId),
      ).resolves.toEqual([
        expect.objectContaining({
          type: "subagent_started",
          subagentInvocationId: taskMessageId,
          childConversationId,
        }),
        {
          type: "subagent_ended",
          subagentInvocationId: taskMessageId,
          outcome: "success",
        },
      ]);
      // The parent Turn uses the Actor of the child Turn that sent the
      // reply. A reply that names another parent runs as the Event system
      // Actor.
      const resultMessage = parentWork!.messages[0]!;
      const resultEntry = {
        actor: EVENT_SYSTEM_ACTOR,
        author: EVENT_MESSAGE_AUTHOR,
        message: resultMessage,
        source: createEventSource({
          eventKey: resultMessage.inboundMessageId,
          eventType: "agent.update",
          identifier: childConversationId,
          namespace: "junior",
        }),
      };
      await expect(
        withSenderActors(testApp(), {
          kind: "mailbox",
          batch: [resultEntry],
        }),
      ).resolves.toMatchObject({
        batch: [{ actor: slackSpawnInput.actor }],
      });
      await expect(
        withSenderActors(testApp(), {
          kind: "mailbox",
          batch: [
            {
              ...resultEntry,
              message: {
                ...resultMessage,
                conversationId: parentConversationId,
              },
            },
          ],
        }),
      ).resolves.toMatchObject({ batch: [{ actor: EVENT_SYSTEM_ACTOR }] });
      expect(
        (
          await loadConversationProjection(testApp(), {
            conversationId: childConversationId,
          })
        ).messages,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "assistant",
            content: [
              expect.objectContaining({
                type: "text",
                text: "Durable child result",
              }),
            ],
          }),
        ]),
      );
      // A child posts nothing to its Location. Its task and its final text
      // are message events in its own transcript.
      await expect(
        loadMessageEvents(testApp(), childConversationId),
      ).resolves.toEqual([
        expect.objectContaining({
          type: "message",
          messageId: taskMessageId,
          role: "user",
          text: expect.stringContaining(slackSpawnInput.input),
          meta: expect.objectContaining({
            requestText: slackSpawnInput.input,
          }),
        }),
        expect.objectContaining({
          type: "message",
          role: "assistant",
          text: "Durable child result",
        }),
      ]);
      await expect(
        loadTurnEvents(testApp(), childConversationId),
      ).resolves.toEqual([
        expect.objectContaining({
          data: expect.objectContaining({
            inputMessageIds: [taskMessageId],
            turnId,
            type: "turn_started",
          }),
        }),
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: "success",
            turnId,
            type: "turn_completed",
          }),
        }),
      ]);
      // The dashboard shows the task as parent agent input, not as the
      // person who started the root, with the final text as its answer.
      const api = await signedInJuniorApi(testApp(), "reader@example.com");
      const childPath = `http://localhost/api/conversations/${encodeURIComponent(childConversationId)}`;
      const outline = conversationOutlineSchema.parse(
        await (await api.request(`${childPath}/outline`)).json(),
      );
      expect(outline.items).toEqual([
        expect.objectContaining({
          fromParentAgent: true,
          reply: "Durable child result",
        }),
      ]);
      const eventPage = conversationEventPageSchema.parse(
        await (
          await api.request(
            `${childPath}/events?message=${encodeURIComponent(taskMessageId)}`,
          )
        ).json(),
      );
      expect(eventPage.events.map((event) => event.data)).toContainEqual(
        expect.objectContaining({
          type: "message",
          messageId: taskMessageId,
          fromParentAgent: true,
          // The dashboard shows the parent's words, not the model's tag.
          text: slackSpawnInput.input,
        }),
      );
      expect(run).toHaveBeenCalledOnce();
      expect(run.mock.calls[0]?.[0]).toMatchObject({
        conversationId: childConversationId,
        // The parent agent wrote the task, so it is an instruction with no
        // person behind it.
        instruction: { provenance: { authority: "instruction" } },
        disabledFeatures: ["interactive-auth"],
        reasoning: "medium",
        actor: slackSpawnInput.actor,
        destination: slackDestination,
        location: {
          id: expect.any(String),
          provider: "slack",
          teamId: "T123",
          channelId: "C123",
          threadTs: "1712345.0001",
        },
        source: { kind: "parent_message" },
      });
      expect(run.mock.calls[0]?.[0].instruction.provenance).not.toHaveProperty(
        "actor",
      );
      expect(run.mock.calls[0]?.[0].instruction.text).toContain(
        slackSpawnInput.input,
      );
      expect(observedVisibility).toBe("public");

      // A child Conversation has one prompt cache. A Watch Event and its own
      // child agent's reply run on its Conversation loop, as its task does,
      // and they must send the same system prompt and tools.
      vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
      const processChild = async () => {
        // Event input waits for its burst window, as on a root.
        vi.setSystemTime(Date.now() + 60_000);
        await process(queue.takeMessageFor(childConversationId));
      };
      await appendAndEnqueueInboundMessage(testApp(), {
        message: createEventInboundMessage({
          event: {
            eventKey: "deploy-1",
            eventType: "deployment.failed",
            identifier: "getsentry/junior",
            namespace: "github",
            occurredAtMs: Date.now(),
            trustedSummary: "A deployment failed.",
          },
          subscription: {
            conversationId: childConversationId,
            id: "watch-1",
          },
          text: "Deploy failed.",
        }),
        queue,
        state,
      });
      await processChild();
      const helper = await spawnChildAgent(
        testApp(),
        {
          ...slackSpawnInput,
          idempotencyKey: "helper-1",
          parentConversationId: childConversationId,
          parentToolCallId: "helper-1",
          parentTurnId: turnId,
        },
        { conversationStore, queue, state },
      );
      await enqueueStarterUpdate(testApp(), {
        actor: slackSpawnInput.actor,
        messageKey: "helper-reply",
        queue,
        update: { status: "done", text: "Helper fact." },
        sender: {
          childConversationId: helper.childConversationId,
          parentConversationId: childConversationId,
        },
        state,
        turnId: "turn_helper",
      });
      await processChild();
      // The helper's result is data, not the person's instruction. The
      // Turn still runs as the person.
      const helperInput = (
        await testApp().stores.events.loadCurrentHistory(childConversationId)
      ).find(
        (event) =>
          event.data.type === "user_message" &&
          JSON.stringify(event.data).includes("Helper fact."),
      );
      expect(helperInput?.data).toMatchObject({
        provenance: { authority: "context", actor: slackSpawnInput.actor },
      });
      // A Turn records each input Message once. Its reply is a
      // `message_handled` row, not an edit of the Message.
      await expectNoMessageRewrites(testApp(), childConversationId);
      expect(
        run.mock.calls.map(([childRun]) => [
          childRun.source.kind,
          childRun.location?.provider,
        ]),
      ).toEqual([
        ["parent_message", "slack"],
        ["event", "slack"],
        ["event", "slack"],
      ]);
      // The model stream reads each request as a transcript.
      const definitions = modelContexts.map(({ messages }) => ({
        systemPrompt: getCurrentSystemPrompt(messages),
        tools: getCurrentTools(messages).map((tool) => tool.name),
      }));
      expect(definitions).toHaveLength(3);
      expect(definitions[0]!.systemPrompt).not.toBe("");
      expect(definitions[1]).toEqual(definitions[0]);
      expect(definitions[2]).toEqual(definitions[0]);
      // A person's stop of the parent starts no parent Turn for the unread
      // reply.
      await stopConversationAndChildAgents(testApp(), {
        conversationId: slackParentConversationId,
        nowMs: Date.now(),
        state,
        stoppedAtMs: Date.now(),
      });
      await expect(
        getConversationWorkState({
          conversationId: slackParentConversationId,
          state,
        }),
      ).resolves.toMatchObject({ execution: { pendingMessages: [] } });
    } finally {
      vi.useRealTimers();
      await fixture.close();
    }
  });

  const blockedMissing = "Approval to open the PR. Ask the user.";
  const nothingChanged = {
    type: "text" as const,
    text: "Bot comment needs no change.",
  };
  const finalText = {
    type: "text" as const,
    text: "Draft summary for the parent.",
  };
  const cutOff = (stopReason: "length" | "aborted") => ({
    type: "text" as const,
    text: "Draft summary for the",
    stopReason,
  });
  it.each([
    {
      name: "failed",
      outputs: [{ type: "error" as const, errorMessage: "model unavailable" }],
      terminal: {
        failureCode: "model_execution_failed",
        type: "turn_failed",
      },
      subagentOutcome: "error",
      parentMessages: [
        expect.stringMatching(/status="failed">\n[\s\S]*\nmodel unavailable\n/),
      ],
      // The model error leaves execution idle. The child still lists its
      // failure.
      lastResult: "failed" as const,
      status: "failed" as const,
    },
    {
      // A Thread tells its parent that the work it gave failed.
      name: "failed thread",
      kind: "thread" as const,
      outputs: [{ type: "error" as const, errorMessage: "model unavailable" }],
      terminal: {
        failureCode: "model_execution_failed",
        type: "turn_failed",
      },
      subagentOutcome: "error",
      parentMessages: [
        expect.stringMatching(/status="failed">\n[\s\S]*\nmodel unavailable\n/),
      ],
      lastResult: "failed" as const,
      status: "failed" as const,
    },
    {
      // A blocked report is a result, not a model failure.
      name: "blocked",
      outputs: [
        {
          type: "toolCall" as const,
          name: "reportBlocked",
          arguments: { missing: blockedMissing },
        },
      ],
      terminal: { outcome: "blocked", type: "turn_completed" },
      subagentOutcome: "blocked",
      lastResult: "blocked" as const,
      status: "idle" as const,
      parentMessages: [
        expect.stringMatching(
          /status="blocked">\n[\s\S]*\nApproval to open the PR/,
        ),
      ],
    },
    {
      // A Task that waits on its own Timer still works. Its final text still
      // reports, and the parent decides.
      name: "waiting",
      outputs: [
        {
          type: "toolCall" as const,
          name: "watchTimer",
          arguments: { after_ms: 60_000, intent: "Check the deploy again." },
        },
        nothingChanged,
      ],
      terminal: { outcome: "success", type: "turn_completed" },
      subagentOutcome: "success",
      lastResult: "done" as const,
      status: "idle" as const,
      parentMessages: [
        expect.stringMatching(
          /status="done">\n[\s\S]*\nBot comment needs no change\.\n/,
        ),
      ],
    },
    {
      // A Turn that sent its reply before its worker was lost already
      // reported. Its retry sends no second result.
      name: "retry after a reply",
      replied: true,
      outputs: [nothingChanged],
      terminal: { outcome: "success", type: "turn_completed" },
      subagentOutcome: "success",
      lastResult: "done" as const,
      status: "done" as const,
      parentMessages: [
        expect.stringMatching(/status="done">\n[\s\S]*\nLost reply\.\n/),
      ],
    },
    {
      // A Task's final text is its reply. It needs no tool call.
      name: "final text",
      outputs: [finalText],
      terminal: { outcome: "success", type: "turn_completed" },
      subagentOutcome: "success",
      lastResult: "done" as const,
      status: "done" as const,
      parentMessages: [
        expect.stringMatching(
          /status="done">\n[\s\S]*\nDraft summary for the parent\.\n/,
        ),
      ],
    },
    {
      name: "final text thread",
      kind: "thread" as const,
      outputs: [finalText],
      terminal: { outcome: "success", type: "turn_completed" },
      subagentOutcome: "success",
      lastResult: "done" as const,
      status: "done" as const,
      parentMessages: [
        expect.stringMatching(
          /status="done">\n[\s\S]*\nDraft summary for the parent\.\n/,
        ),
      ],
    },
    {
      // Final text that the output limit cut off is a failure, not a reply.
      name: "cut off",
      // The cut-off text is not delivered.
      undelivered: ["Draft summary for the"],
      outputs: [cutOff("length")],
      terminal: {
        failureCode: "model_execution_failed",
        type: "turn_failed",
      },
      subagentOutcome: "error",
      parentMessages: [
        expect.stringMatching(
          /status="failed">\n[\s\S]*\nThe final text was cut off at the model's output length limit\.\n/,
        ),
      ],
      lastResult: "failed" as const,
      status: "failed" as const,
    },
    {
      name: "aborted thread",
      // The cut-off text is not delivered.
      undelivered: ["Draft summary for the"],
      kind: "thread" as const,
      outputs: [cutOff("aborted")],
      terminal: {
        failureCode: "model_execution_failed",
        type: "turn_failed",
      },
      subagentOutcome: "error",
      parentMessages: [
        expect.stringMatching(
          /status="failed">\n[\s\S]*\nThe final text was cut off when the model request was aborted\.\n/,
        ),
      ],
      lastResult: "failed" as const,
      status: "failed" as const,
    },
  ])(
    "finishes a $name child Turn after saving its result",
    async ({
      kind,
      lastResult,
      outputs,
      parentMessages,
      replied,
      status,
      subagentOutcome,
      terminal,
      undelivered = [],
    }) => {
      // Guardian reviews the waiting Task's watchTimer.
      mockGuardianAllows();
      const { conversationStore, fixture } =
        await prepareParentConversation(testApp());
      const modelStream = vi.fn(createModelStream(outputs));
      const { process, queue, state } = await createConversationWorkHarness(
        testApp(),
        createModelAgentRunner(testApp(), modelStream),
      );
      try {
        const { childConversationId } = await spawnChildAgent(
          testApp(),
          {
            ...spawnInput,
            idempotencyKey: "failed-result-1",
            parentToolCallId: "failed-result-1",
            parentTurnId: "parent-turn",
            ...(kind ? { kind } : undefined),
          },
          { conversationStore, queue, state },
        );
        const turnId = parentTaskTurnId(
          parentConversationId,
          "failed-result-1",
        );
        if (replied) {
          await enqueueStarterUpdate(testApp(), {
            actor: spawnInput.actor,
            messageKey: turnId,
            queue,
            update: { status: "done", text: "Lost reply." },
            sender: { childConversationId, parentConversationId },
            state,
            turnId,
          });
        }

        await expect(
          process(queue.takeMessageFor(childConversationId)),
        ).resolves.toMatchObject({ status: "completed" });

        expect(modelStream).toHaveBeenCalledTimes(outputs.length);
        const delivered = JSON.stringify(
          await loadMessageEvents(testApp(), childConversationId),
        );
        expect(undelivered.filter((text) => delivered.includes(text))).toEqual(
          [],
        );
        await expect(
          loadTurnEvents(testApp(), childConversationId),
        ).resolves.toEqual([
          expect.objectContaining({
            data: expect.objectContaining({ type: "turn_started", turnId }),
          }),
          expect.objectContaining({
            data: expect.objectContaining({ ...terminal, turnId }),
          }),
        ]);
        await expect(
          loadSubagentEvents(testApp(), parentConversationId),
        ).resolves.toEqual([
          expect.objectContaining({ type: "subagent_started" }),
          {
            type: "subagent_ended",
            subagentInvocationId: getParentMessageId(
              parentConversationId,
              "failed-result-1",
            ),
            outcome: subagentOutcome,
          },
        ]);
        const parentWork = await getConversationWorkState({
          conversationId: parentConversationId,
          state,
        });
        expect(
          (parentWork?.messages ?? []).map((message) => message.input.text),
        ).toEqual(parentMessages);
        const { agents } = await createListAgentsTool(testApp(), {
          conversationId: parentConversationId,
        }).execute!({}, {});
        expect(agents).toEqual([expect.objectContaining({ status })]);
        expect(agents[0]!.last_result).toBe(lastResult);

        // The dashboard lists the child with the same status and its last

        // result.
        const api = await signedInJuniorApi(testApp(), "reader@example.com");
        const report = await api.request(
          `http://localhost/api/conversations/${encodeURIComponent(parentConversationId)}/agents`,
        );
        expect(
          conversationChildAgentsReportSchema.parse(await report.json()).agents,
        ).toEqual([expect.objectContaining({ lastResult, status })]);
      } finally {
        await fixture.close();
      }
    },
  );

  // When a child's Turn yields, the next wake must resume that Turn, also
  // when the child was stopped while its Turn stayed paused. A resume wake
  // has no messages, but its last try is still final, so a resume that keeps
  // failing tells the parent.
  const resumed = [expect.stringContaining("Resumed child result")];
  it.each([
    {
      name: "a parent task",
      runs: 2,
      parentMessages: resumed,
    },
    {
      // The swap keeps the earlier Turn's answer after the mark. It belongs
      // to that Turn, so the resumed slice still calls the model.
      name: "a child that swapped in a summary at Turn start",
      earlierAnswer: true,
      runs: 2,
      parentMessages: resumed,
    },
    {
      // The fork history holds the parent's answer, but not this Turn's.
      name: "a fork child",
      fork: true,
      runs: 2,
      parentMessages: resumed,
    },
    {
      // A worker that committed fork history after the Turn start stopped
      // before it committed any. The history must not join the Turn.
      name: "a fork child whose Turn started before its history",
      fork: true,
      turnStartedFirst: true,
      runs: 2,
      parentMessages: resumed,
    },
    {
      // The parent stopped the child, so it gets no result.
      name: "a stopped child",
      stopBeforeWake: true,
      runs: 1,
      parentMessages: [],
    },
    {
      name: "a resume that keeps failing",
      failedResumes: CONVERSATION_WORK_MAX_RETRIES - 1,
      runs: CONVERSATION_WORK_MAX_RETRIES + 1,
      parentMessages: [
        expect.stringMatching(/status="failed"[\s\S]*resume unavailable/),
      ],
    },
  ])(
    "resumes a yielded child Turn for $name",
    async ({
      earlierAnswer = false,
      fork = false,
      failedResumes = 0,
      parentMessages,
      runs,
      stopBeforeWake = false,
      turnStartedFirst = false,
    }) => {
      const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
      const markDone = vi.fn((_input: { itemId: string }) => ({}));
      const { context: appContext } = await createTestApp({
        plugins: upkeepPlugins(markDone),
      });
      const { conversationStore, fixture } =
        await prepareParentConversation(appContext);
      const agentRunner = createModelAgentRunner(
        appContext,
        createModelStream([
          {
            type: "toolCall",
            name: "upkeep_markDone",
            arguments: { itemId: "item-7" },
          },
          { type: "text", text: "Resumed child result" },
        ]),
      );
      const run = vi.spyOn(agentRunner, "run");
      const { process, queue, state } = await createConversationWorkHarness(
        appContext,
        agentRunner,
      );
      try {
        const { childConversationId } = await spawnChildAgent(
          appContext,
          {
            ...spawnInput,
            idempotencyKey: "resume-1",
            parentToolCallId: fork
              ? await prepareForkParentHistory(appContext)
              : "resume-1",
            parentTurnId: "parent-turn",
            ...(fork ? { fork } : undefined),
          },
          { conversationStore, queue, state },
        );
        const turnId = parentTaskTurnId(parentConversationId, "resume-1");
        if (earlierAnswer) {
          await prepareSummarizedHistory(appContext, childConversationId);
        }
        if (turnStartedFirst) {
          await recordTurnStart(appContext, childConversationId, turnId);
        }
        // Child results also wake the parent. This test runs only the child.
        const processChild = async (softYieldAfterMs?: number) =>
          await process(
            queue.takeMessageFor(childConversationId),
            softYieldAfterMs === undefined ? {} : { softYieldAfterMs },
          );
        await expect(processChild(0)).resolves.toMatchObject({
          status: "yielded",
        });
        const paused = (await getTurnRecord(
          appContext,
          childConversationId,
          turnId,
        ))!;
        expect(paused).toMatchObject({
          state: "paused",
          resumeReason: "yield",
          source: { kind: "parent_message" },
          piMessages: expect.arrayContaining([
            expect.objectContaining({
              role: "toolResult",
              toolName: "upkeep_markDone",
            }),
          ]),
        });
        // The paused Turn has no answer yet. An earlier Turn's answer is
        // below its start.
        const turnStart = await loadTurnStart(
          appContext,
          childConversationId,
          turnId,
        );
        expect(
          savedTurnMessages(paused, turnStart).map(({ message }) => message),
        ).not.toContainEqual(expect.objectContaining({ toolName: "reply" }));
        if (stopBeforeWake) {
          // The stop request outlives the paused run. The stopped child
          // takes the resume wake and does not run again.
          await createStopAgentTool(appContext, parentConversationId).execute!(
            { conversation_id: childConversationId },
            {},
          );
        }
        if (failedResumes > 0) {
          run.mockRejectedValue(new Error("resume unavailable"));
        }
        for (let retry = 0; retry < failedResumes; retry++) {
          await expect(processChild()).resolves.toMatchObject({
            status: "failed",
          });
          // Each retry wake has a new idempotency key from the clock.
          clock.mockReturnValue(clock() + 1_000);
        }

        await expect(processChild()).resolves.toMatchObject({
          status: "completed",
        });
        expect(run).toHaveBeenCalledTimes(runs);
        const parentWork = await getConversationWorkState({
          conversationId: parentConversationId,
          state,
        });
        expect(
          (parentWork?.messages ?? []).map((message) => message.input.text),
        ).toEqual(parentMessages);
        // An ended child leaves no paused Turn that a later wake could resume.
        await expect(
          getTurnRecord(appContext, childConversationId, turnId),
        ).resolves.not.toMatchObject({ state: "paused" });
        const projection = (
          await loadConversationProjection(appContext, {
            conversationId: childConversationId,
          })
        ).messages;
        expect(
          projection.filter(
            (message) =>
              message.role === "toolResult" &&
              message.toolName === "upkeep_markDone",
          ),
        ).toHaveLength(1);
        // The approve tool skips action review, also in a child, and runs
        // once across the pause and the pick-up.
        expect(markDone).toHaveBeenCalledOnce();
        const events =
          await appContext.stores.events.loadHistory(childConversationId);
        expect(
          events.filter(
            (event) => event.data.type === "guardian_action_reviewed",
          ),
        ).toEqual([]);
      } finally {
        await fixture.close();
      }
    },
  );
});
