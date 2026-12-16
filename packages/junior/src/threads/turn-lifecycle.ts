import { closeRequests, failTurnRequests } from "@/lead/requests";
import { syncLeadSignals } from "@/chat/providers/slack/lead-signals";
import type { LeadOutcome } from "@/lead/decision";
import type { AppContext } from "@/app/context-types";
import type { Actor } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import type {
  ThreadEventStore,
  ThreadTurnFailureCode,
  ThreadTurnFailureReason,
} from "./history";
import { turnStartedKey } from "@/threads/turn-keys";
import { turnEndStatus } from "@/threads/sql/stored-status";
import { publishAgentUpdate } from "@/threads/watch-events";
import { failedTurnUpdate, readTurnUpdate } from "@/threads/turn-update";
import { isEventInboundMessageId } from "@/chat/events/inbound-message-id";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";

export type ThreadTurnApp = Pick<
  AppContext,
  | "config"
  | "plugins"
  | "queue"
  | "slackAdapter"
  | "slackUsers"
  | "sql"
  | "state"
  | "stores"
>;

/** Product-owned inputs for opening one correlated conversation turn. */
export interface StartThreadTurnInput {
  conversationId: string;
  createdAtMs: number;
  inputMessageIds: string[];
  surface: "slack" | "api" | "scheduler" | "internal";
  threadContextThroughSeq?: number | undefined;
  turnId: string;
}

export type TurnAnswerText = { kind: "final_text" | "note"; text: string };

export interface CompleteThreadTurnInput {
  lead?: LeadOutcome;
  conversationId: string;
  createdAtMs: number;
  answer?: TurnAnswerText | undefined;
  outcome: "success" | "no_reply" | "cancelled" | "blocked";
  awaitingAnswer?: true | undefined;
  liveWatch?: true | undefined;
  reportAs?: Actor | undefined;
  turnId: string;
}

export interface FailThreadTurnInput {
  conversationId: string;
  createdAtMs: number;
  eventId?: string;
  failureCode: ThreadTurnFailureCode;
  failureReason?: ThreadTurnFailureReason;
  failureText?: string | undefined;
  reportAs?: Actor | undefined;
  turnId: string;
}

export interface TurnStart {
  seq: number;
  startedAtMs: number;
}

export async function loadTurnStart(
  app: Pick<AppContext, "sql" | "stores">,
  threadId: string,
  turnId: string,
): Promise<TurnStart | undefined> {
  const event = await app.stores.events.loadByIdempotencyKey(
    threadId,
    turnStartedKey(turnId),
  );
  return event?.data.type === "turn_started"
    ? { seq: event.seq, startedAtMs: event.createdAtMs }
    : undefined;
}

export interface ThreadTurnLifecycle {
  start(input: StartThreadTurnInput): Promise<void>;
  complete(input: CompleteThreadTurnInput): Promise<void>;
  fail(input: FailThreadTurnInput): Promise<void>;
}

export class ThreadTurnLifecycleService implements ThreadTurnLifecycle {
  private readonly app: ThreadTurnApp;
  private readonly events: ThreadEventStore;
  private readonly watchQueue: () => ThreadWorkQueue;
  private readonly state: StateAdapter | undefined;

  constructor(
    events: ThreadEventStore,
    options: {
      app: ThreadTurnApp;
      state?: StateAdapter | undefined;
      watchQueue: () => ThreadWorkQueue;
    },
  ) {
    this.app = options.app;
    this.events = events;
    this.watchQueue = options.watchQueue;
    this.state = options.state;
  }

  async start(input: StartThreadTurnInput): Promise<void> {
    await this.events.append(input.conversationId, [
      {
        idempotencyKey: turnStartedKey(input.turnId),
        createdAtMs: input.createdAtMs,
        data: {
          type: "turn_started",
          turnId: input.turnId,
          inputMessageIds: input.inputMessageIds,
          surface: input.surface,
          ...(input.threadContextThroughSeq === undefined
            ? undefined
            : { threadContextThroughSeq: input.threadContextThroughSeq }),
        },
      },
    ]);
  }

  async loadInputMessageIds(
    threadId: string,
    turnId: string,
  ): Promise<string[] | undefined> {
    const event = await this.events.loadByIdempotencyKey(
      threadId,
      turnStartedKey(turnId),
    );
    return event?.data.type === "turn_started"
      ? event.data.inputMessageIds
      : undefined;
  }

  async complete(input: CompleteThreadTurnInput): Promise<void> {
    const status = turnEndStatus(input);
    await this.events.append(
      input.conversationId,
      [
        {
          idempotencyKey: turnTerminalKey(input.turnId),
          createdAtMs: input.createdAtMs,
          data: {
            type: "turn_completed",
            turnId: input.turnId,
            outcome: input.outcome,
          },
        },
      ],
      status ? { status: { status, endedTurnId: input.turnId } } : {},
    );
    await this.publishTerminal(input);
  }

  async fail(input: FailThreadTurnInput): Promise<void> {
    await this.events.append(input.conversationId, [
      {
        idempotencyKey: turnTerminalKey(input.turnId),
        createdAtMs: input.createdAtMs,
        data: {
          type: "turn_failed",
          turnId: input.turnId,
          failureCode: input.failureCode,
          ...(input.failureReason
            ? { failureReason: input.failureReason }
            : undefined),
          ...(input.eventId ? { eventId: input.eventId } : undefined),
        },
      },
    ]);
    await this.publishTerminal(input);
  }

  private async publishTerminal(input: {
    lead?: LeadOutcome;
    conversationId: string;
    createdAtMs: number;
    answer?: TurnAnswerText | undefined;
    failureText?: string | undefined;
    reportAs?: Actor | undefined;
    turnId: string;
  }): Promise<void> {
    const options = {
      nowMs: input.createdAtMs,
      queue: this.watchQueue(),
      ...(input.reportAs ? { starter: input.reportAs } : undefined),
      state: this.state,
    };
    const stored = await this.events.loadByIdempotencyKey(
      input.conversationId,
      turnTerminalKey(input.turnId),
    );
    const failed =
      stored?.data.type === "turn_failed" ||
      (stored?.data.type === "turn_completed" &&
        stored.data.outcome === "cancelled");
    if (failed || input.lead) {
      if (failed) {
        await failTurnRequests(
          this.app.sql.db(),
          input.conversationId,
          input.turnId,
        );
      } else if (input.lead && stored?.data.type === "turn_completed") {
        const reactions = await closeRequests(
          this.app.sql.db(),
          input.conversationId,
          input.turnId,
          input.lead,
          input.createdAtMs,
        );
        if (reactions.length)
          await this.events.append(input.conversationId, reactions);
      }
      await syncLeadSignals(this.app, input);
    }
    if (stored?.data.type === "turn_failed") {
      const { failureCode } = stored.data;
      await publishAgentUpdate(
        this.app,
        input.conversationId,
        { type: "turn_failed", turnId: input.turnId },
        {
          ...options,
          update: async () => failedTurnUpdate(failureCode, input.failureText),
        },
      );
      return;
    }
    if (stored?.data.type !== "turn_completed") return;
    const { outcome } = stored.data;
    const terminalSeq = stored.seq;
    let eventOnly: Promise<boolean> | undefined;
    const startedByEventsOnly = () =>
      (eventOnly ??= this.loadInputMessageIds(
        input.conversationId,
        input.turnId,
      ).then(
        (inputs) =>
          inputs !== undefined &&
          inputs.length > 0 &&
          inputs.every(isEventInboundMessageId),
      ));
    await publishAgentUpdate(
      this.app,
      input.conversationId,
      { type: "turn", turnId: input.turnId },
      {
        ...options,
        skip: startedByEventsOnly,
        update: async () => {
          if (outcome === "no_reply" && input.answer?.kind === "final_text") {
            return { status: "done", text: input.answer.text };
          }
          const start = await this.events.loadByIdempotencyKey(
            input.conversationId,
            turnStartedKey(input.turnId),
          );
          return await readTurnUpdate(this.events, {
            conversationId: input.conversationId,
            outcome,
            startSeq: start?.seq ?? terminalSeq,
            terminalSeq,
            turnId: input.turnId,
            ...(input.answer ? { answerText: input.answer.text } : undefined),
          });
        },
      },
    );
  }
}

export function turnTerminalKey(turnId: string): string {
  return `turn:${turnId}:terminal`;
}

export function createTurnLifecycle(
  app: ThreadTurnApp,
): ThreadTurnLifecycleService {
  return new ThreadTurnLifecycleService(app.stores.events, {
    app,
    watchQueue: () => createVercelThreadWorkQueue(app),
  });
}
