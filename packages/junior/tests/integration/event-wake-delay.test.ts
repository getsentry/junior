import { getAppContext } from "@/app/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enqueueEventNotification } from "@/chat/events/notification";
import { createWatch } from "@/chat/events/store";
import type { AgentRun } from "@/chat/agent/types";
import { getConversationEventStore } from "@/chat/db";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { findActorIdentityId } from "@/chat/identities/actor";
import {
  appendAndEnqueueWebMessage,
  createConversationId,
  recordWebConversationActivity,
} from "@/chat/conversations/web-input";
import {
  resolveMailboxTurnWork,
  type MailboxTurnWork,
} from "@/chat/task-execution/mailbox-turn";
import { createConversationTurnWorker } from "@/chat/task-execution/conversation-turn";
import { getTurnRecord } from "@/chat/task-execution/checkpoint";
import { processConversationQueueMessage } from "@/chat/task-execution/vercel-callback";
import type {
  ConversationWorkerContext,
  ConversationWorkerResult,
} from "@/chat/task-execution/worker";
import {
  closeConversationFixture,
  createConversationFixture,
} from "../fixtures/conversation";
import { createModelAgentRunnerForRun } from "../fixtures/agent-runner";
import { createModelStream } from "../fixtures/model-stream";

function requireConversationTurn(
  worker: (
    context: ConversationWorkerContext,
    resolved: MailboxTurnWork,
  ) => Promise<ConversationWorkerResult>,
) {
  return async (
    context: ConversationWorkerContext,
  ): Promise<ConversationWorkerResult> => {
    const resolved = await resolveMailboxTurnWork(getAppContext(), context);
    if (!resolved) throw new Error("Expected Conversation mailbox work");
    return await worker(context, resolved);
  };
}

describe("event wake delay", () => {
  afterEach(async () => {
    await closeConversationFixture();
    vi.restoreAllMocks();
  });

  it("waits for a burst of events before running one Turn", async () => {
    const { actor, conversationStore, queue, state } =
      await createConversationFixture();
    const conversationId = createConversationId({
      actorEmail: actor.email,
      idempotencyKey: "event-burst-1",
    });
    await recordWebConversationActivity({
      actor,
      conversationId,
      conversationStore,
      nowMs: 1,
    });
    await conversationStore.recordActivity({
      activityAtMs: 1,
      conversationId,
      nowMs: 1,
      title: "Events",
    });

    const baseMs = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(baseMs);
    const watch = (input: {
      events: string[];
      guidance?: Record<string, string>;
      identifier: string;
      intent: string;
      label: string;
      namespace: string;
      resourceType: string;
    }) =>
      createWatch(
        getAppContext(),
        { conversationId, expiresAtMs: baseMs + 3_600_000, ...input },
        { nowMs: baseMs, state },
      );
    const prWatch = await watch({
      events: [
        "pull_request.review.approved",
        "pull_request.review_comment.created",
      ],
      guidance: {
        "pull_request.review_comment.created": "Reply on the thread.",
      },
      identifier: "getsentry/junior#2245",
      intent: "Maintain this pull request.",
      label: "GitHub PR getsentry/junior#2245",
      namespace: "github",
      resourceType: "pull_request",
    });
    // A second Watch on the same PR keeps its own instructions.
    const releaseWatch = await watch({
      events: ["pull_request.merged"],
      identifier: "getsentry/junior#2245",
      intent: "Post release notes after merge.",
      label: "GitHub PR getsentry/junior#2245",
      namespace: "github",
      resourceType: "pull_request",
    });
    const deployWatch = await watch({
      events: ["deployment.succeeded"],
      identifier: "prj_junior:production",
      intent: "Report deploy results.",
      label: "Vercel deployment junior-prod",
      namespace: "vercel",
      resourceType: "deployment",
    });
    const notify = (
      subscription: typeof prWatch,
      eventKey: string,
      eventType: string,
      trustedSummary: string,
      people?: string[],
    ) =>
      enqueueEventNotification(getAppContext(), {
        doneBy: people ? { handle: "dcramer", mention: people[0]! } : undefined,
        event: {
          eventKey,
          eventType,
          identifier: subscription.identifier,
          namespace: subscription.namespace,
          occurredAtMs: Date.now(),
          trustedSummary,
        },
        people,
        queue,
        state,
        subscription,
      });

    await notify(
      prWatch,
      "github:delivery-1:pull_request.review.approved",
      "pull_request.review.approved",
      "Approved by dcramer.",
      ["<@U123>"],
    );
    expect(queue.sentRecords()).toEqual([
      expect.objectContaining({ delayMs: 30_000 }),
    ]);

    const agentRuns: AgentRun[] = [];
    const run = requireConversationTurn(
      createConversationTurnWorker(
        getAppContext(),
        createModelAgentRunnerForRun((agentRun) => {
          agentRuns.push(agentRun);
          return createModelStream([
            { type: "text", text: "Handled the events." },
          ]);
        }),
      ),
    );
    const processNext = () =>
      processConversationQueueMessage(getAppContext(), queue.takeMessage(), {
        conversationStore,
        queue,
        run,
      });

    // A person's message runs now. The Event keeps waiting.
    nowSpy.mockReturnValue(baseMs + 100);
    await appendAndEnqueueWebMessage(
      getAppContext(),
      {
        actor,
        conversationId,
        idempotencyKey: "human-message",
        message: "Please check now",
      },
      { conversationStore, queue, state },
    );
    await expect(processNext()).resolves.toEqual({
      status: "pending_requeued",
    });
    expect(agentRuns).toHaveLength(1);

    // Events from other Watches and providers join the same wait window.
    nowSpy.mockReturnValue(baseMs + 200);
    await notify(
      deployWatch,
      "vercel:hook-1:deployment.succeeded",
      "deployment.succeeded",
      "Deployment dpl_1 succeeded.",
    );
    nowSpy.mockReturnValue(baseMs + 300);
    await notify(
      prWatch,
      "github:delivery-2:pull_request.review_comment.created",
      "pull_request.review_comment.created",
      "Inline comment from cursor[bot].",
    );
    nowSpy.mockReturnValue(baseMs + 400);
    await notify(
      releaseWatch,
      "github:delivery-3:pull_request.merged",
      "pull_request.merged",
      "Merged by dcramer.",
    );
    // A repeated delivery of the same Event for the same Watch is dropped.
    await expect(
      notify(
        prWatch,
        "github:delivery-1:pull_request.review.approved",
        "pull_request.review.approved",
        "Approved by dcramer.",
      ),
    ).resolves.toMatchObject({ status: "duplicate" });

    // Each extra Event adds 5s to the 30s wait.
    nowSpy.mockReturnValue(baseMs + 30_000);
    await expect(processNext()).resolves.toEqual({
      status: "pending_requeued",
    });
    expect(agentRuns).toHaveLength(1);
    expect(queue.sentRecords().at(-1)).toMatchObject({ delayMs: 15_000 });

    nowSpy.mockReturnValue(baseMs + 45_000);
    await expect(processNext()).resolves.toEqual({ status: "completed" });
    expect(agentRuns).toHaveLength(2);

    const savedEvents =
      await getConversationEventStore().loadHistory(conversationId);
    const userMessages = savedEvents.flatMap((event) =>
      event.data.type === "message" && event.data.role === "user"
        ? [event.data]
        : [],
    );
    expect(userMessages.map((message) => message.text)[0]).toBe(
      "Please check now",
    );
    expect(userMessages).toHaveLength(2);
    // Ingress sets each Message author. The event Turn stays system-acted.
    expect(userMessages.map((message) => message.authorIdentityId)).toEqual([
      await findActorIdentityId(getAppContext().sql.db(), actor),
      await findActorIdentityId(getAppContext().sql.db(), EVENT_SYSTEM_ACTOR),
    ]);
    expect(userMessages.every((message) => message.authorIdentityId)).toBe(
      true,
    );
    expect(agentRuns[1]?.actor).toMatchObject({ platform: "system" });
    // Each Turn keeps the Identity of its Actor, not of the event author.
    const turns = await Promise.all(
      agentRuns.map((agentRun) =>
        getTurnRecord(getAppContext(), conversationId, agentRun.turnId),
      ),
    );
    expect(turns.map((turn) => turn?.actorIdentityId)).toEqual(
      userMessages.map((message) => message.authorIdentityId),
    );
    // The one message lists every Event, not only the first.
    expect(userMessages[1]!.meta?.["events"]).toEqual([
      expect.objectContaining({
        eventType: "pull_request.review.approved",
        label: prWatch.label,
        trustedSummary: "Approved by dcramer.",
      }),
      expect.objectContaining({
        eventType: "deployment.succeeded",
        label: deployWatch.label,
      }),
      expect.objectContaining({
        eventType: "pull_request.review_comment.created",
        label: prWatch.label,
      }),
      expect.objectContaining({
        eventType: "pull_request.merged",
        label: releaseWatch.label,
      }),
    ]);
    // Each Watch states its instructions once and keeps its Events together.
    const text = userMessages[1]!.text;
    expect(text).toContain("You received 4 events.");
    expect(text.match(/<instructions>/g)).toHaveLength(3);
    expect(text).toContain(
      [
        `<watch about="${prWatch.label}">`,
        '<people><@U123> (did Event 1; called "dcramer" in the Event data)</people>',
        'If your reply is to <@U123>, write to them as "you". Otherwise call them <@U123>, not "dcramer".',
        `<instructions>${prWatch.intent}</instructions>`,
      ].join("\n"),
    );
    expect(text).toContain(
      "- pull_request.review_comment.created: Reply on the thread.",
    );
    expect(text).toContain(
      '<event index="1" type="pull_request.review.approved">\n<summary>Approved by dcramer.</summary>\n</event>\n<event index="2" type="pull_request.review_comment.created">',
    );
    expect(text).toContain(
      [
        `<watch about="${deployWatch.label}">`,
        `<instructions>${deployWatch.intent}</instructions>`,
        '<event index="3" type="deployment.succeeded">',
      ].join("\n"),
    );
    expect(text).toContain(
      [
        `<instructions>${releaseWatch.intent}</instructions>`,
        '<event index="4" type="pull_request.merged">',
      ].join("\n"),
    );
  });
});
