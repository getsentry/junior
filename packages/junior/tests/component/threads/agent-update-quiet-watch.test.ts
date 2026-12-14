import { describe, expect, it } from "vitest";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { publishAgentUpdate } from "@/threads/watch-events";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { createWatch } from "@/chat/events/store";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/threads/structured-events";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { juniorThreads } from "@/db/schema";
import { deliverToWatch } from "@/delivery/watch";
import { createThreadWorkQueueTestAdapter } from "../../fixtures/thread-work";
import { useAppContext } from "../../fixtures/app-context";
import { buildJuniorSqlThread, useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

const WATCHER_ID = "local:web:watcher";
const TARGET_ID = "agent:watched";
const NOW_MS = 1_800_000_000_000;

// The watched Conversation is in the watcher's tree, so the watcher may
// read it.
async function storeThreads() {
  await testApp()
    .sql.db()
    .insert(juniorThreads)
    .values([
      buildJuniorSqlThread({
        actor: null,
        conversationId: WATCHER_ID,
        destination: null,
      }),
      buildJuniorSqlThread({
        actor: null,
        conversationId: TARGET_ID,
        destination: null,
        parentConversationId: WATCHER_ID,
        rootConversationId: WATCHER_ID,
      }),
    ]);
}

function watchTarget(input: { events: string[]; quietEvents?: string[] }) {
  return createWatch(
    testApp(),
    {
      conversationId: WATCHER_ID,
      expiresAtMs: NOW_MS + 60_000,
      identifier: TARGET_ID,
      intent: "Tell me when it finishes.",
      label: "Conversation watched",
      namespace: CORE_EVENT_NAMESPACE,
      resourceType: "agent",
      ...input,
    },
    { nowMs: NOW_MS },
  );
}

// createWatch refuses a Watch whose every event is quiet, and an agent sends
// only agent.update. So this stored Watch also names an event that no agent
// sends, which keeps agent.update quiet.
function watchTargetQuietly() {
  return watchTarget({
    events: [AGENT_UPDATE_EVENT_TYPE, "agent.retired"],
    quietEvents: [AGENT_UPDATE_EVENT_TYPE],
  });
}

async function watcherNotes() {
  const page = await testApp().stores.events.query(WATCHER_ID, {
    limit: 10,
    types: ["structured_event"],
  });
  return page.events.map((event) => event.data);
}

async function watcherInputs() {
  const state = await getThreadWorkState({
    conversationId: WATCHER_ID,
    state: testApp().state,
  });
  return state?.execution.pendingMessages ?? [];
}

const quietNote = expect.objectContaining({
  name: "conversation_note",
  content: {
    text: expect.stringContaining("A Watch received this Event quietly"),
  },
});

describe("an agent update to a Watch that marks it quiet", () => {
  describe("on main", () => {
    function publish() {
      return publishAgentUpdate(
        testApp(),
        TARGET_ID,
        { type: "turn", turnId: "turn-1" },
        {
          nowMs: NOW_MS,
          queue: createThreadWorkQueueTestAdapter(),
          starter: false,
          update: async () => ({ status: "done", text: "Deployed." }),
        },
      );
    }

    it("adds a Conversation note and starts no Turn", async () => {
      await storeThreads();
      await watchTargetQuietly();

      await publish();

      await expect(watcherNotes()).resolves.toEqual([quietNote]);
      await expect(watcherInputs()).resolves.toEqual([]);
    });

    it("adds no note when another Watch of the Conversation starts a Turn for it", async () => {
      await storeThreads();
      await watchTargetQuietly();
      await watchTarget({ events: [AGENT_UPDATE_EVENT_TYPE] });

      await publish();

      await expect(watcherNotes()).resolves.toEqual([]);
      await expect(watcherInputs()).resolves.toEqual([
        expect.objectContaining({ source: "event" }),
      ]);
    });
  });

  describe("on core", () => {
    // The agent update that a core Turn's end writes, with its outbox row's
    // Watch, as `recordAgentUpdate` stores them.
    async function storeAgentUpdate() {
      const [event] = await testApp().stores.events.append(TARGET_ID, [
        {
          createdAtMs: NOW_MS,
          data: {
            type: "structured_event",
            namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
            name: "agent_update",
            version: 1,
            turnId: "turn-1",
            content: {
              actor: { platform: "system", name: "event" },
              status: "done",
              stillWorks: false,
              text: "Deployed.",
            },
          },
        },
      ]);
      return event!.seq;
    }

    it("adds a Conversation note and starts no Turn", async () => {
      await storeThreads();
      const watch = await watchTargetQuietly();
      const eventSeq = await storeAgentUpdate();

      await deliverToWatch(
        testApp(),
        { executor: testApp().sql, state: testApp().state },
        {
          rowId: crypto.randomUUID(),
          conversationId: TARGET_ID,
          eventSeq,
          turnId: "turn-1",
          watchId: watch.id,
        },
      );

      await expect(watcherNotes()).resolves.toEqual([quietNote]);
      await expect(watcherInputs()).resolves.toEqual([]);
    });
  });
});
