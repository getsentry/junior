import { describe, expect, it, vi } from "vitest";
import { TurnInputCommitLostError } from "@/chat/runtime/turn";
import type { JuniorRuntimeServiceOverrides } from "@/chat/app/services";
import type { SubscribedReplyRoute } from "@/chat/services/subscribed-reply-router-policy";
import { createProviderError } from "@/chat/services/provider-error";
import type { AgentRun } from "@/chat/agent/types";
import { createTestChatRuntime } from "../../fixtures/chat-runtime";
import {
  createTestMessage,
  createTestSlackThread,
  createTestDestination,
  type TestSlackThread,
  toPostedText,
} from "../../fixtures/slack-harness";
import { hydrateConversationMessages } from "@/conversations/messages";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { createWatch, listWatches } from "@/chat/events/store";
import {
  createModelAgentRunnerForRun,
  neverRunAgentRunner,
} from "../../fixtures/agent-runner";
import { createModelStream } from "../../fixtures/model-stream";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

const emptyThreadReplies = async () => [];

function createRuntime(
  args: {
    services?: JuniorRuntimeServiceOverrides;
  } = {},
) {
  const services = args.services ?? {};
  return createTestChatRuntime(testApp(), {
    services: {
      ...services,
      visionContext: {
        listSlackThreadReplies: emptyThreadReplies,
        ...(services.visionContext ?? {}),
      },
    },
  });
}

/** Turn options; an unowned Slack thread's Conversation id is its thread id. */
function opts(thread: TestSlackThread, conversationId = thread.id) {
  return {
    conversationId,
    destination: createTestDestination(thread),
  };
}

function routeDecision(route: SubscribedReplyRoute, probability = 1) {
  return {
    answers: {
      route: { choice: route, probabilities: { [route]: probability } },
    },
  };
}

function replyForRun(selectText: (run: AgentRun) => string) {
  return createModelAgentRunnerForRun(testApp(), (run) =>
    createModelStream([{ type: "text", text: selectText(run) }]),
  );
}

describe("Slack behavior: subscribed messages", () => {
  it("skips reply when classifier says not to reply", async () => {
    const classifierCalls: string[] = [];

    const { slackRuntime } = createTestChatRuntime(testApp(), {
      services: {
        subscribedReplyPolicy: {
          completeDecision: async (params: { state: string }) => {
            classifierCalls.push(params.state);
            return { ...routeDecision("stay_quiet"), costUsd: 0.002 };
          },
        },
        agentRunner: neverRunAgentRunner(),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002000.000",
      runId: "run-subscribed-skip",
    });
    const turn = opts(thread, "agent-dispatch:skip-thread-owner");
    const message = createTestMessage({
      id: "m-subscribed-skip",
      text: "sounds good thanks everyone",
      isMention: false,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
    });

    await slackRuntime.handleSubscribedMessage(thread, message, turn);

    expect(classifierCalls).toHaveLength(1);
    expect(thread.posts).toHaveLength(0);
    const events = await testApp().stores.events.loadHistory(
      turn.conversationId,
    );
    expect(events.map((event) => event.data)).toContainEqual(
      expect.objectContaining({ name: "passive_reply_routed" }),
    );
  });

  it("rethrows retryable classifier provider errors for durable retry", async () => {
    const providerError = createProviderError(
      new Error("Anthropic stream ended before message_stop"),
    );

    const { slackRuntime } = createTestChatRuntime(testApp(), {
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            throw providerError;
          },
        },
        agentRunner: neverRunAgentRunner(),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002000.001",
    });
    const message = createTestMessage({
      id: "m-subscribed-provider-retry",
      text: "can you check this?",
      isMention: false,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
    });

    await expect(
      slackRuntime.handleSubscribedMessage(thread, message, opts(thread)),
    ).rejects.toBe(providerError);
    expect(thread.posts).toHaveLength(0);
  });

  it("replies when classifier approves a subscribed-thread message", async () => {
    const classifierCalls: string[] = [];
    const replyCalls: string[] = [];

    const { slackRuntime } = createTestChatRuntime(testApp(), {
      services: {
        subscribedReplyPolicy: {
          completeDecision: async (params: { state: string }) => {
            classifierCalls.push(params.state);
            return routeDecision("reply");
          },
        },
        agentRunner: replyForRun((run) => {
          replyCalls.push(run.instruction.text);
          return "Action item captured: monitor dashboards for 30 minutes.";
        }),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002001.000",
    });
    const message = createTestMessage({
      id: "m-subscribed-reply",
      text: "can you suggest one concrete next step?",
      isMention: false,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
    });

    await slackRuntime.handleSubscribedMessage(thread, message, opts(thread));

    expect(classifierCalls).toHaveLength(1);
    expect(replyCalls).toHaveLength(1);
    expect(thread.posts).toHaveLength(1);
    expect(toPostedText(thread.posts[0])).toContain("monitor dashboards");
  });

  it("replies directly to explicit mentions in subscribed threads", async () => {
    let classifierCalled = false;
    const replyCalls: string[] = [];

    const { slackRuntime } = createTestChatRuntime(testApp(), {
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            return routeDecision("reply");
          },
        },
        agentRunner: replyForRun((run) => {
          replyCalls.push(run.instruction.text);
          return "Yes. Shipping status is green.";
        }),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002002.000",
    });
    const message = createTestMessage({
      id: "m-subscribed-mention",
      text: "<@U0APP> quick status?",
      isMention: true,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
    });

    await slackRuntime.handleSubscribedMessage(thread, message, opts(thread));

    expect(classifierCalled).toBe(false);
    expect(replyCalls).toHaveLength(1);
    expect(thread.posts).toHaveLength(1);
    expect(toPostedText(thread.posts[0])).toContain("Shipping status is green");
  });

  it("treats queued explicit mentions as part of the subscribed turn", async () => {
    let classifierCalled = false;
    const replyCalls: Array<{
      piMessages?: unknown[] | undefined;
      prompt: string;
    }> = [];

    const { slackRuntime } = createTestChatRuntime(testApp(), {
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            throw new Error(
              "classifier should be bypassed for queued explicit mentions",
            );
          },
        },
        agentRunner: replyForRun((run) => {
          replyCalls.push({
            prompt: run.instruction.text,
            piMessages: run.history ? [...run.history.messages] : undefined,
          });
          return "Handled queued subscribed turn.";
        }),
      },
    });
    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002002.250",
    });
    const queued = createTestMessage({
      id: "m-subscribed-queued-mention",
      text: "<@U0APP> first queued request",
      isMention: true,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
    });
    const latest = createTestMessage({
      id: "m-subscribed-queued-latest",
      text: "latest follow-up",
      isMention: false,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
    });

    await slackRuntime.handleSubscribedMessage(thread, latest, {
      ...opts(thread),
      messageContext: {
        skipped: [
          queued,
          createTestMessage({
            id: "m-subscribed-queued-other-stop",
            text: "<@UOTHER> stop",
            isMention: false,
            slackThreadId: thread.id,
            author: { userId: "U0TESTER" },
          }),
        ],
        totalSinceLastHandler: 3,
      },
    });

    expect(classifierCalled).toBe(false);
    expect(replyCalls).toHaveLength(1);
    expect(replyCalls[0]?.prompt).toContain("latest follow-up");
    expect(replyCalls[0]?.prompt).not.toContain("first queued request");
    expect(JSON.stringify(replyCalls[0]?.piMessages)).toContain(
      "first queued request",
    );
    expect(thread.posts).toHaveLength(1);
    expect(toPostedText(thread.posts[0])).toContain(
      "Handled queued subscribed turn.",
    );
  });

  it("forces unsubscribe on !stop, cancels the owning Conversation's Watches, and only re-engages on a later direct mention", async () => {
    let classifierCalled = false;
    const replyCalls: string[] = [];

    const { slackRuntime } = createTestChatRuntime(testApp(), {
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            return routeDecision("unsubscribe");
          },
        },
        agentRunner: replyForRun((run) => {
          replyCalls.push(run.instruction.text);
          return replyCalls.length === 1
            ? "I can help with this thread."
            : "I'm back because you mentioned me again.";
        }),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002002.500",
    });
    // An Automation run owns this thread; its Conversation id differs.
    const conversationId = "agent-dispatch:stop-thread-owner";
    const turn = opts(thread, conversationId);

    await slackRuntime.handleNewMention(
      thread,
      createTestMessage({
        id: "m-stop-thread-initial",
        text: "<@U0APP> can you help here?",
        isMention: true,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      turn,
    );

    expect(thread.subscribed).toBe(true);

    const subscriptionDestination = createTestDestination(thread);
    if (subscriptionDestination.platform !== "slack") {
      throw new Error("expected slack destination");
    }
    const expiresAtMs = Date.now() + 60_000;
    await createWatch(testApp(), {
      conversationId,
      events: ["pull_request.checks.failed"],
      expiresAtMs,
      intent: "Watch CI for this thread.",
      label: "Pull request checks",
      namespace: "github",
      identifier: "getsentry/junior#100",
      resourceType: "pull_request",
    });
    await createWatch(testApp(), {
      conversationId,
      events: ["issue.closed"],
      expiresAtMs,
      intent: "Watch the issue for this thread.",
      label: "Tracking issue",
      namespace: "github",
      identifier: "getsentry/junior#101",
      resourceType: "issue",
    });

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-stop-thread-opt-out",
        text: "!stop",
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      turn,
    );

    expect(classifierCalled).toBe(false);
    expect(replyCalls).toHaveLength(1);
    expect(thread.subscribed).toBe(false);
    expect(await listWatches(testApp(), { conversationId })).toEqual([]);
    expect(toPostedText(thread.posts[1])).toContain(
      "I'll stay out of this thread unless someone @mentions me again.",
    );

    await slackRuntime.handleNewMention(
      thread,
      createTestMessage({
        id: "m-stop-thread-remention",
        text: "<@U0APP> actually, can you jump back in?",
        isMention: true,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      turn,
    );

    expect(replyCalls).toHaveLength(2);
    expect(thread.subscribed).toBe(true);
    expect(toPostedText(thread.posts[2])).toContain(
      "I'm back because you mentioned me again.",
    );
  });

  it("short-circuits acknowledgment messages without calling the classifier", async () => {
    let classifierCalled = false;

    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            throw new Error(
              "classifier should be bypassed for acknowledgments",
            );
          },
        },
        agentRunner: neverRunAgentRunner(),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002003.000",
    });
    const message = createTestMessage({
      id: "m-subscribed-ack",
      text: "thanks!",
      isMention: false,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
    });

    await slackRuntime.handleSubscribedMessage(thread, message, opts(thread));

    expect(classifierCalled).toBe(false);
    expect(thread.posts).toHaveLength(0);
  });

  it("routes acknowledgment text with attachments through the classifier", async () => {
    let classifierCalled = false;

    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            return routeDecision("stay_quiet", 0.95);
          },
        },
        agentRunner: neverRunAgentRunner(),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002003.125",
    });
    const message = createTestMessage({
      id: "m-subscribed-ack-attachment",
      text: "thanks!",
      isMention: false,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
      attachments: [
        {
          type: "image",
          url: "https://example.com/chart.png",
        },
      ],
    });

    await slackRuntime.handleSubscribedMessage(thread, message, opts(thread));

    expect(classifierCalled).toBe(true);
    expect(thread.posts).toHaveLength(0);
  });

  it("routes attachment-only passive messages through the classifier", async () => {
    let classifierCalled = false;

    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            return routeDecision("stay_quiet", 0.95);
          },
        },
        agentRunner: neverRunAgentRunner(),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002003.250",
    });
    const message = createTestMessage({
      id: "m-subscribed-attachment-only",
      text: "",
      isMention: false,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
      attachments: [
        {
          type: "image",
          url: "https://example.com/chart.png",
        },
      ],
    });

    await slackRuntime.handleSubscribedMessage(thread, message, opts(thread));

    expect(classifierCalled).toBe(true);
    expect(thread.posts).toHaveLength(0);
  });

  it("routes legacy attachment-only passive messages through the classifier", async () => {
    let classifierCalled = false;

    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async (args) => {
            classifierCalled = true;
            expect(args.state).toContain("Deploy failed");
            expect(args.state).toContain("Service: checkout");
            return routeDecision("stay_quiet", 0.95);
          },
        },
        agentRunner: neverRunAgentRunner(),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002003.275",
    });
    const message = createTestMessage({
      id: "m-subscribed-legacy-attachment-only",
      text: "",
      isMention: false,
      slackThreadId: thread.id,
      author: { userId: "U0TESTER" },
      raw: {
        channel: "C0BEHAVIOR",
        ts: "1700002003.275",
        thread_ts: "1700002003.275",
        attachments: [
          {
            fallback: "Deploy failed",
            fields: [{ title: "Service", value: "checkout" }],
          },
        ],
      },
    });

    await slackRuntime.handleSubscribedMessage(thread, message, opts(thread));

    expect(classifierCalled).toBe(true);
    expect(thread.posts).toHaveLength(0);
  });

  it("routes generic immediate follow-up questions through the classifier", async () => {
    let classifierCalled = false;
    const agentRuns: AgentRun[] = [];

    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            return routeDecision("stay_quiet", 0.95);
          },
        },
        agentRunner: replyForRun((run) => {
          agentRuns.push(run);
          return "Deploy summarized.";
        }),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002003.300",
    });
    await slackRuntime.handleNewMention(
      thread,
      createTestMessage({
        id: "m-subscribed-generic-side-1",
        text: "<@U0APP> summarize the deploy",
        isMention: true,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      opts(thread),
    );

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-subscribed-generic-side-2",
        text: "can you check on this?",
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      opts(thread),
    );

    expect(classifierCalled).toBe(true);
    expect(agentRuns).toHaveLength(1);
    expect(thread.posts).toHaveLength(1);
  });

  it("routes generic immediate attachment follow-ups through the classifier", async () => {
    let classifierCalled = false;
    const agentRuns: AgentRun[] = [];

    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            return routeDecision("stay_quiet", 0.95);
          },
        },
        agentRunner: replyForRun((run) => {
          agentRuns.push(run);
          return "Deploy summarized.";
        }),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002003.350",
    });
    await slackRuntime.handleNewMention(
      thread,
      createTestMessage({
        id: "m-subscribed-generic-side-attachment-1",
        text: "<@U0APP> summarize the deploy",
        isMention: true,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      opts(thread),
    );

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-subscribed-generic-side-attachment-2",
        text: "can you check on this?",
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
        attachments: [
          {
            type: "image",
            url: "https://example.com/screenshot.png",
          },
        ],
      }),
      opts(thread),
    );

    expect(classifierCalled).toBe(true);
    expect(agentRuns).toHaveLength(1);
    expect(thread.posts).toHaveLength(1);
  });

  it.each(["@Cursor can you help address issue 87?", "@Cursor !stop"])(
    "stays silent for another bot's message: %s",
    async (text) => {
      let classifierCalled = false;

      const { slackRuntime } = createRuntime({
        services: {
          subscribedReplyPolicy: {
            completeDecision: async () => {
              classifierCalled = true;
              throw new Error(
                "classifier should be bypassed for messages addressed to another bot",
              );
            },
          },
          agentRunner: neverRunAgentRunner(),
        },
      });

      const thread = await createTestSlackThread(testApp(), {
        id: "slack:C0BEHAVIOR:1700002003.500",
      });
      const message = createTestMessage({
        id: "m-subscribed-other-bot",
        text,
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      });

      await slackRuntime.handleSubscribedMessage(thread, message, opts(thread));

      expect(classifierCalled).toBe(false);
      expect(thread.posts).toHaveLength(0);
      const conversation = coerceThreadConversationState(
        (await thread.state) ?? {},
      );
      await hydrateConversationMessages(testApp(), {
        conversation,
        conversationId: thread.id,
      });
      expect(conversation.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "m-subscribed-other-bot",
            text,
            meta: expect.objectContaining({
              replied: false,
              skippedReason: "directed_to_other_party:named_mention:Cursor",
            }),
          }),
        ]),
      );
      expect(conversation.processing?.lastCompletedAtMs).toEqual(
        expect.any(Number),
      );
    },
  );

  it("replies immediately to directed follow-up questions after junior just spoke", async () => {
    let classifierCalled = false;
    const replyCalls: string[] = [];

    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            return routeDecision("reply", 0.95);
          },
        },
        agentRunner: replyForRun((run) => {
          replyCalls.push(run.instruction.text);
          return "You asked for the budget by Friday.";
        }),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002004.000",
    });
    await slackRuntime.handleNewMention(
      thread,
      createTestMessage({
        id: "m-subscribed-followup-1",
        text: "<@U0APP> I need the budget by Friday",
        isMention: true,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      opts(thread),
    );

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-subscribed-followup-2",
        text: "what did you just say about the budget?",
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      opts(thread),
    );

    expect(classifierCalled).toBe(false);
    expect(replyCalls).toContain("what did you just say about the budget?");
    expect(thread.posts).toHaveLength(2);
    expect(toPostedText(thread.posts[1])).toContain("budget by Friday");
  });

  it("replies immediately to terse clarifications after junior just spoke", async () => {
    let classifierCalled = false;
    const replyCalls: string[] = [];

    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => {
            classifierCalled = true;
            return routeDecision("reply", 0.65);
          },
        },
        agentRunner: replyForRun((run) => {
          replyCalls.push(run.instruction.text);
          return replyCalls.length === 1
            ? "The deploy changed billing, auth, and the API gateway."
            : "The three services were billing, auth, and the API gateway.";
        }),
      },
    });

    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0BEHAVIOR:1700002004.500",
    });
    await slackRuntime.handleNewMention(
      thread,
      createTestMessage({
        id: "m-subscribed-low-confidence-followup-1",
        text: "<@U0APP> what changed in the deploy?",
        isMention: true,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      opts(thread),
    );

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-subscribed-low-confidence-followup-2",
        text: "which one?",
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      opts(thread),
    );

    expect(classifierCalled).toBe(false);
    expect(replyCalls).toContain("which one?");
    expect(thread.posts).toHaveLength(2);
    expect(toPostedText(thread.posts[1])).toContain(
      "billing, auth, and the API gateway",
    );
  });

  // Regression: skipped subscribed messages must commit inbound input so the
  // durable mailbox does not re-enqueue them forever.
  it("calls ack when preflight skips a message directed at another user", async () => {
    const { slackRuntime } = createRuntime();
    const ack = vi.fn().mockResolvedValue(undefined);
    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0REGRESS:1700010000.001",
    });

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-preflight-skip",
        text: "@Alice can you take a look at this?",
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      {
        ...opts(thread),
        ack,
      },
    );

    expect(ack).toHaveBeenCalledTimes(1);
    expect(thread.posts).toHaveLength(0);
  });

  it("preserves an unrelated active continuation when preflight skips a message", async () => {
    const { slackRuntime } = createRuntime();
    const ack = vi.fn().mockResolvedValue(undefined);
    const activeTurnId = "turn_existing_resume";
    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0REGRESS:1700010000.005",
      state: {
        conversation: {
          processing: {
            activeTurnId,
          },
        },
      },
    });

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-preflight-skip-while-resuming",
        text: "@Alice can you take this one?",
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      {
        ...opts(thread),
        ack,
      },
    );

    const state = (await thread.state) ?? {};
    const conversation = state["conversation"] as {
      processing?: { activeTurnId?: string };
    };
    expect(ack).toHaveBeenCalledTimes(1);
    expect(conversation.processing?.activeTurnId).toBe(activeTurnId);
    expect(thread.posts).toHaveLength(0);
  });

  it("calls ack when the classifier decides not to reply", async () => {
    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => routeDecision("stay_quiet", 0.9),
        },
      },
    });
    const ack = vi.fn().mockResolvedValue(undefined);
    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0REGRESS:1700010000.002",
    });

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-classifier-skip",
        text: "sounds good, let's ship it",
        isMention: false,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      {
        ...opts(thread),
        ack,
      },
    );

    expect(ack).toHaveBeenCalledTimes(1);
    expect(thread.posts).toHaveLength(0);
  });

  it("calls ack on the opt-out skip path", async () => {
    const { slackRuntime } = createRuntime({
      services: {
        subscribedReplyPolicy: {
          completeDecision: async () => routeDecision("unsubscribe"),
        },
      },
    });
    const ack = vi.fn().mockResolvedValue(undefined);
    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0REGRESS:1700010000.003",
    });
    // Subscribe first so opt-out has something to unsubscribe from.
    await thread.subscribe();

    await slackRuntime.handleSubscribedMessage(
      thread,
      createTestMessage({
        id: "m-optout-skip",
        text: "<@U0APP> stop",
        isMention: true,
        slackThreadId: thread.id,
        author: { userId: "U0TESTER" },
      }),
      {
        ...opts(thread),
        ack,
      },
    );

    expect(ack).toHaveBeenCalledTimes(1);
  });

  it("propagates TurnInputCommitLostError when ack fails on skip", async () => {
    const { slackRuntime } = createRuntime();
    const commitError = new TurnInputCommitLostError(
      "lease lost during skip commit",
    );
    const ack = vi.fn().mockRejectedValue(commitError);
    const thread = await createTestSlackThread(testApp(), {
      id: "slack:C0REGRESS:1700010000.004",
    });

    await expect(
      slackRuntime.handleSubscribedMessage(
        thread,
        createTestMessage({
          id: "m-commit-lost",
          text: "@Alice handle this please",
          isMention: false,
          slackThreadId: thread.id,
          author: { userId: "U0TESTER" },
        }),
        {
          ...opts(thread),
          ack,
        },
      ),
    ).rejects.toThrow(TurnInputCommitLostError);
  });
});
