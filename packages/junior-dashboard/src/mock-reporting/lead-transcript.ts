import type {
  ActorIdentity,
  ThreadReportEvent,
} from "@sentry/junior/api/schema";

import {
  mockReceivedAgentMessage,
  mockSentAgentMessage,
} from "./agent-messages";
import { readMockInboxItem } from "./inbox-items";
import { NOW_MS } from "./fixtures";

type MockEventData = ThreadReportEvent["data"];

type MockStart = { threadId: string; task: string; title: string };

const MINUTE_MS = 60_000;

const latency: MockStart = {
  threadId: "slack:CQA123:1770003600.000200",
  task: "Find why checkout p95 latency rose this morning and name the change that caused it.",
  title: "Investigate checkout latency",
};
const sentaur: MockStart = {
  threadId: "slack:CQA456:1770028800.000900",
  task: "Triage the failed Sentaur GoCD deployments and get the canary healthy again.",
  title: "Triage Sentaur GoCD deployment failures",
};
const triage: MockStart = {
  threadId: "slack:CQA123:1770000000.000100",
  task: "Triage last night's checkout latency alert.",
  title: "Checkout latency triage",
};
const deploy: MockStart = {
  threadId: "slack:CQA777:1770014400.000500",
  task: "Find why the snuba deploy failed and whether to roll back.",
  title: "Deployment investigation failed",
};

/** Two members share a Lead. One Request fails and one needs a decision. */
export function mockLeadEvents(
  actorIdentity: ActorIdentity,
  otherMember: ActorIdentity,
): ThreadReportEvent[] {
  const events: ThreadReportEvent[] = [];
  const push = (atMs: number, data: MockEventData) => {
    events.push({
      createdAt: new Date(atMs).toISOString(),
      data,
      seq: events.length,
    });
  };
  const turn = (args: {
    atMs: number;
    id: string;
    input: MockEventData & { type: "message" };
    reply?: string;
    question?: string;
    /** Messages to Conversations that the Lead started. */
    sends?: { text: string; to: MockStart }[];
    starts?: MockStart[];
  }) => {
    let at = args.atMs;
    const step = () => (at += 1_000);
    push(at, args.input);
    push(step(), {
      type: "turn_lifecycle",
      turnId: args.id,
      state: "started",
      inputMessageIds: [args.input.messageId],
    });
    for (const [index, start] of (args.starts ?? []).entries()) {
      const toolCallId = `${args.id}-start-${index}`;
      const startedAt = new Date(step()).toISOString();
      const startedSeq = events.length;
      push(at, {
        type: "tool_calls",
        calls: [
          {
            toolCallId,
            name: "startAgent",
            status: "running",
            startedAt,
            startedSeq,
            input: { kind: "thread", task: start.task, title: start.title },
          },
        ],
      });
      const childStartedAt = new Date(step()).toISOString();
      const childStartedSeq = events.length;
      push(at, {
        type: "subagent",
        startedSeq: childStartedSeq,
        startedAt: childStartedAt,
        childThreadId: start.threadId,
        childKind: "thread",
        subagentKind: "agent",
        task: start.task,
        title: start.title,
        parentToolCallId: toolCallId,
        status:
          start === deploy
            ? "error"
            : start === sentaur
              ? "blocked"
              : start === triage
                ? "completed"
                : "running",
      });
      push(step(), {
        type: "tool_calls",
        calls: [
          {
            toolCallId,
            name: "startAgent",
            status: "completed",
            startedAt,
            startedSeq,
            output: { conversation_id: start.threadId },
          },
        ],
      });
    }
    for (const [index, send] of (args.sends ?? []).entries()) {
      const [sending, sent] = mockSentAgentMessage({
        toolCallId: `${args.id}-send-${index}`,
        startedAt: new Date(step()).toISOString(),
        startedSeq: events.length,
        to: send.to.threadId,
        text: send.text,
        result: { threadId: send.to.threadId, delivery: "queued" },
      });
      push(at, sending);
      push(step(), sent);
    }
    if (args.question)
      push(step(), {
        type: "tool_calls",
        calls: [
          {
            name: "askUserQuestion",
            input: { questions: [{ question: args.question }] },
            output: JSON.stringify({ item: { id: "qa-sentaur-restart" } }),
            status: "completed",
            toolCallId: "add-qa-sentaur-restart",
          },
        ],
      });
    if (args.reply)
      push(step(), {
        type: "message",
        messageId: `${args.id}-reply`,
        role: "assistant",
        text: args.reply,
      });
    push(step(), {
      type: "turn_lifecycle",
      turnId: args.id,
      state: "succeeded",
    });
  };
  const report = (
    status: string,
    watched: MockStart,
    summary: string,
    text: string,
    n = 0,
  ): MockEventData & { type: "message" } => ({
    type: "message",
    messageId: `mock-lead-${status}-${watched.threadId}${n ? `-${n}` : ""}`,
    role: "user",
    eventType: "agent.update",
    eventNamespace: "junior",
    eventIdentifier: watched.threadId,
    eventStatus: status,
    trustedSummary: summary,
    text,
  });

  turn({
    atMs: NOW_MS - 180 * MINUTE_MS,
    id: "mock-lead-morning",
    input: {
      type: "message",
      messageId: "mock-lead-morning-request",
      role: "user",
      source: "web",
      actorIdentity: otherMember,
      text: "Triage last night's checkout latency alert, and find out why the snuba deploy failed.",
    },
    starts: [triage, deploy],
  });
  turn({
    atMs: NOW_MS - 55 * MINUTE_MS,
    id: "mock-lead-latency",
    input: {
      type: "message",
      messageId: "mock-lead-latency-request",
      role: "user",
      source: "web",
      actorIdentity,
      text: "Checkout got slow again this morning. Find out why, and triage the Sentaur GoCD failures. Tell me when either needs me.",
    },
    sends: [
      {
        to: triage,
        text: "Checkout got slow again this morning. Can last night's cause explain it? Reply here.",
      },
    ],
    starts: [latency, sentaur],
  });
  turn({
    atMs: NOW_MS - 50 * MINUTE_MS,
    id: "mock-lead-triage-message",
    input: mockReceivedAgentMessage({
      messageId: "mock-lead-triage-message-input",
      sender: {
        threadId: triage.threadId,
        source: "child_agent",
      },
      text: "No. Last night's spike came from the cache eviction bug, and its fix shipped at 2 AM. This morning's rise is only in the EU region, so it has another cause.",
    }),
  });
  for (const [n, minutesAgo] of [42, 38].entries()) {
    push(
      NOW_MS - minutesAgo * MINUTE_MS,
      report(
        "done",
        latency,
        `"${latency.title}" finished a Turn.`,
        "Still narrowing it down: the EU checkout pods are the only ones slower.",
        n + 1,
      ),
    );
  }
  turn({
    atMs: NOW_MS - 36 * MINUTE_MS,
    id: "mock-lead-sentaur-waiting",
    input: report(
      "waiting",
      sentaur,
      `"${sentaur.title}" waits on the person.`,
      "Restarting the stuck canary agents needs your approval.",
    ),
    question: "Restart the two stuck canary agents?",
  });
  turn({
    atMs: NOW_MS - 35 * MINUTE_MS,
    id: "mock-lead-deploy-failed",
    input: report(
      "failed",
      deploy,
      `"${deploy.title}" failed.`,
      "Lost access to the GoCD API halfway through the investigation.",
    ),
    reply:
      "The checkout spike came from a cache eviction. I couldn’t verify the deploy failure because GoCD denied access.",
  });
  return events;
}

/** Keep the sample Lead's receipts and status in sync with its card. */
export function mockLeadReport(events: ThreadReportEvent[]) {
  const reactions: Record<string, string> = {};
  const replies = new Set(
    events.flatMap(({ data }) =>
      data.type === "message" && data.role === "assistant"
        ? [data.messageId]
        : [],
    ),
  );
  let statusLine: string | undefined;
  for (const { data, seq } of events) {
    if (data.type !== "message" || data.role !== "user" || data.eventType)
      continue;
    if (data.messageId === "mock-lead-morning-request") {
      reactions[seq] = "❌";
    } else if (data.messageId === "mock-lead-latency-request") {
      reactions[seq] = "👀";
      const waiting =
        readMockInboxItem(NOW_MS, "qa-sentaur-restart")?.status === "open";
      statusLine = waiting ? "Needs your input" : "Checking results";
    } else if (replies.has("mock-reply:" + data.messageId)) {
      reactions[seq] = "✅";
    } else {
      reactions[seq] = "👀";
      statusLine ??= "Working";
    }
  }
  return { reactions, statusLine };
}
