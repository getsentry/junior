import { getAppContext } from "@/app/context";
import { type HistoryReplacement } from "@/core/history/items";
import { createConversationWorkQueueTestAdapter } from "../../fixtures/conversation-work";
import { describe, expect, it } from "vitest";
import type {
  ConversationEvent,
  ConversationEventPage,
  ConversationEventQuery,
  ConversationEventStore,
  HistoryReplacementResult,
  MessageHistory,
  NewConversationEvent,
} from "@/chat/conversations/history";
import { ConversationTurnLifecycleService } from "@/chat/conversations/turn-lifecycle";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

useAppContext();

class MemoryConversationEventStore implements ConversationEventStore {
  readonly history: ConversationEvent[] = [];
  private readonly idempotencyKeys = new Set<string>();

  async append(
    _conversationId: string,
    events: NewConversationEvent[],
  ): Promise<ConversationEvent[]> {
    const appended: ConversationEvent[] = [];
    for (const event of events) {
      if (
        event.idempotencyKey &&
        this.idempotencyKeys.has(event.idempotencyKey)
      ) {
        continue;
      }
      if (event.idempotencyKey) {
        this.idempotencyKeys.add(event.idempotencyKey);
      }
      const persisted = {
        schemaVersion: 1 as const,
        seq: this.history.length,
        historyVersion: 0,
        ...(event.idempotencyKey
          ? { idempotencyKey: event.idempotencyKey }
          : undefined),
        createdAtMs: event.createdAtMs,
        data: event.data,
      };
      this.history.push(persisted);
      appended.push(persisted);
    }
    return appended;
  }

  async replaceHistory(
    _conversationId: string,
    _replacement: HistoryReplacement,
  ): Promise<HistoryReplacementResult> {
    throw new Error("not implemented");
  }

  async loadLatestStructuredEvent(): Promise<ConversationEvent | undefined> {
    return undefined;
  }

  async loadLatestInstruction(): Promise<ConversationEvent | undefined> {
    return undefined;
  }

  async loadCurrentHistoryVersion(): Promise<number> {
    return this.history.at(-1)?.historyVersion ?? 0;
  }

  async loadCurrentHistory(): Promise<ConversationEvent[]> {
    return this.history;
  }

  async loadByIdempotencyKey(
    _conversationId: string,
    idempotencyKey: string,
  ): Promise<ConversationEvent | undefined> {
    return this.history.find(
      (event) => event.idempotencyKey === idempotencyKey,
    );
  }

  async loadEventsAfter(
    _conversationId: string,
    afterSeq: number,
  ): Promise<ConversationEvent[]> {
    return this.history.filter((event) => event.seq > afterSeq);
  }

  async loadHistoryContaining(): Promise<ConversationEvent[]> {
    return this.history;
  }

  async loadMessageHistory(): Promise<MessageHistory> {
    return { events: this.history, historyFromSeq: 0 };
  }

  async loadHistory(): Promise<ConversationEvent[]> {
    return this.history;
  }

  async loadEventsOfType(
    _conversationId: string,
    type: string,
  ): Promise<ConversationEvent[]> {
    return this.history.filter((event) => event.data.type === type);
  }

  async loadLatestEventOfTypes(
    _conversationId: string,
    types: readonly string[],
  ): Promise<ConversationEvent | undefined> {
    return [...this.history]
      .reverse()
      .find((event) => types.includes(event.data.type));
  }

  async loadCurrentEventsOfType(
    conversationId: string,
    type: string,
  ): Promise<ConversationEvent[]> {
    const version = await this.loadCurrentHistoryVersion();
    return (await this.loadEventsOfType(conversationId, type)).filter(
      (event) => event.historyVersion === version,
    );
  }

  async query(
    _conversationId: string,
    query: ConversationEventQuery,
  ): Promise<ConversationEventPage> {
    const filtered = this.history.filter((event) => {
      if (query.afterSeq !== undefined && event.seq <= query.afterSeq) {
        return false;
      }
      if (query.beforeSeq !== undefined && event.seq >= query.beforeSeq) {
        return false;
      }
      if (query.types && query.types.length > 0) {
        return query.types.includes(
          event.data.type as (typeof query.types)[number],
        );
      }
      return true;
    });
    const newestFirst = query.afterSeq === undefined;
    const ordered = newestFirst
      ? [...filtered].sort((left, right) => right.seq - left.seq)
      : [...filtered].sort((left, right) => left.seq - right.seq);
    const overflow = ordered.length > query.limit;
    const page = overflow ? ordered.slice(0, query.limit) : ordered;
    const events = newestFirst ? [...page].reverse() : page;
    if (events.length === 0) {
      return { events, hasOlder: false, hasNewer: false };
    }
    const firstSeq = events[0]!.seq;
    const lastSeq = events[events.length - 1]!.seq;
    return {
      events,
      hasOlder: filtered.some((event) => event.seq < firstSeq),
      hasNewer: filtered.some((event) => event.seq > lastSeq),
    };
  }
}

describe("conversation turn lifecycle", () => {
  it("records start retries once with stable correlation", async () => {
    const store = new MemoryConversationEventStore();
    const lifecycle = new ConversationTurnLifecycleService(store, {
      app: getAppContext(),
      watchQueue: createConversationWorkQueueTestAdapter,
    });
    const input = {
      conversationId: "local:test:turn",
      createdAtMs: 100,
      inputMessageIds: ["message-1"],
      surface: "internal" as const,
      turnId: "turn-1",
    };

    await lifecycle.start(input);
    await lifecycle.start(input);

    expect(store.history).toEqual([
      expect.objectContaining({
        idempotencyKey: "turn:turn-1:started",
        data: {
          type: "turn_started",
          turnId: "turn-1",
          inputMessageIds: ["message-1"],
          surface: "internal",
        },
      }),
    ]);
  });

  it("keeps the first terminal fact across retries and conflicts", async () => {
    const store = new MemoryConversationEventStore();
    const lifecycle = new ConversationTurnLifecycleService(store, {
      app: getAppContext(),
      watchQueue: createConversationWorkQueueTestAdapter,
    });

    await lifecycle.complete({
      conversationId: "local:test:turn",
      createdAtMs: 200,
      outcome: "success",
      turnId: "turn-1",
    });
    await lifecycle.complete({
      conversationId: "local:test:turn",
      createdAtMs: 200,
      outcome: "success",
      turnId: "turn-1",
    });
    await lifecycle.fail({
      conversationId: "local:test:turn",
      createdAtMs: 300,
      failureCode: "delivery_failed",
      turnId: "turn-1",
    });

    expect(store.history).toHaveLength(1);
    expect(store.history[0]).toMatchObject({
      idempotencyKey: "turn:turn-1:terminal",
      data: {
        type: "turn_completed",
        turnId: "turn-1",
        outcome: "success",
      },
    });
  });

  it("surfaces append failures to the owning runtime boundary", async () => {
    const appendError = new Error("event store unavailable");
    const store = new MemoryConversationEventStore();
    let attempts = 0;
    store.append = async () => {
      attempts += 1;
      throw appendError;
    };
    const lifecycle = new ConversationTurnLifecycleService(store, {
      app: getAppContext(),
      watchQueue: createConversationWorkQueueTestAdapter,
    });

    await expect(
      lifecycle.start({
        conversationId: "local:test:turn",
        createdAtMs: 100,
        inputMessageIds: ["message-1"],
        surface: "internal",
        turnId: "turn-1",
      }),
    ).rejects.toBe(appendError);
    expect(attempts).toBe(1);
  });
});
