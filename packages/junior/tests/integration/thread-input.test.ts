import { eq } from "drizzle-orm";
import { getAppContext } from "@/app/context";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { buildPromptInput } from "@/chat/agent/prompt";
import { type AgentRun } from "@/chat/agent/types";
import {
  createAndEnqueueConversation,
  webActorFromUser,
} from "@/chat/conversations/web-input";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import { persistThreadStateById } from "@/chat/runtime/thread-state";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { getTurnRecord } from "@/chat/task-execution/checkpoint";
import { recordTurnAuthorization } from "@/chat/task-execution/authorized-turn";
import { getAuthPausedConversationTurnId } from "@/chat/task-execution/mailbox-turn";
import { recoverConversationWork } from "@/chat/task-execution/heartbeat";
import {
  CONVERSATION_WORK_LEASE_TTL_MS,
  getConversationWorkState,
  releaseConversationWork,
  requestAnotherSlice,
  requestConversationWork,
  startConversationWork,
} from "@/chat/task-execution/store";
import { wakePausedTurn } from "@/chat/task-execution/turn-wake";
import { createMessageAgentTool } from "@/chat/tools/runtime/message-agent";
import { juniorConversations } from "@/db/schema";
import {
  slackDestination,
  slackSpawnInput,
  slackParentConversationId,
} from "../fixtures/child-agents";
import { webTestActor } from "../fixtures/conversation";
import {
  createHarness,
  finishRun,
  sendPersonMessage,
  savePersonTurn,
  spawnThread,
  startFinishedThread,
  startThread,
  type Harness,
} from "../fixtures/thread-input";

/** Give the Thread more work from its parent agent, like messageAgent. */
async function sendParentMessage(harness: Harness, toolCallId: string) {
  const parentRun: AgentRun = {
    actor: slackSpawnInput.actor,
    conversationId: slackParentConversationId,
    destination: slackDestination,
    instruction: { text: "Coordinate the work." },
    source: createSlackSource({
      channelId: "C123",
      teamId: "T123",
      threadTs: "1712345.0001",
      visibility: "public",
    }),
    turnId: "parent-turn",
  };
  await createMessageAgentTool(
    bindMessageAgent(getAppContext(), parentRun, {
      queue: harness.queue,
      state: harness.state,
    })!,
  ).execute!(
    { text: "Also check the retry path.", to: harness.agentName },
    {
      toolCallId,
    },
  );
}

/** Record the person's sign-in and send its one empty wake, as OAuth does. */
async function signInAndWake(
  harness: Harness,
  threadId: string,
  turnId: string,
) {
  const request = await recordTurnAuthorization(getAppContext(), {
    actorId: "U123",
    authorizationId: "authorization-1",
    conversationId: threadId,
    destination: slackDestination,
    kind: "plugin",
    provider: "github",
    turnId,
  });
  if (!request) throw new Error("Expected a sign-in wake request");
  await wakePausedTurn(getAppContext(), request, {
    conversationStore: harness.conversationStore,
    queue: harness.queue,
    state: harness.state,
  });
}

/** Leave work paused for its next slice, as a worker does when its Turn yields. */
async function yieldThreadWork(harness: Harness, threadId: string) {
  await requestConversationWork(getAppContext(), {
    conversationId: threadId,
    destination: undefined,
    state: harness.state,
  });
  const lease = await startConversationWork(getAppContext(), {
    conversationId: threadId,
    state: harness.state,
  });
  if (lease.status !== "acquired") throw new Error("Expected a work lease");
  const args = {
    conversationId: threadId,
    destination: undefined,
    leaseToken: lease.leaseToken,
    state: harness.state,
  };
  await requestAnotherSlice(getAppContext(), args);
  await releaseConversationWork(getAppContext(), args);
}

/** Leave the expired lease of a worker that died mid-Turn. */
async function leaveExpiredLease(harness: Harness, threadId: string) {
  const startedAtMs = Date.now() - CONVERSATION_WORK_LEASE_TTL_MS - 1_000;
  await requestConversationWork(getAppContext(), {
    conversationId: threadId,
    destination: undefined,
    nowMs: startedAtMs,
    state: harness.state,
  });
  const lease = await startConversationWork(getAppContext(), {
    conversationId: threadId,
    nowMs: startedAtMs,
    state: harness.state,
  });
  if (lease.status !== "acquired") throw new Error("Expected a work lease");
}

/** Expire the lease of a worker that died mid-Turn, as the heartbeat does. */
async function expireLostWorker(harness: Harness, threadId: string) {
  await leaveExpiredLease(harness, threadId);
  await recoverConversationWork(
    { ...getAppContext(), state: harness.state },
    {
      nowMs: Date.now(),
      queue: harness.queue,
    },
  );
}

/** End a run as blocked on a sign-in it cannot ask for. */
async function endBlocked(): Promise<never> {
  throw new AuthorizationFlowDisabledError("plugin", "github");
}

describe("Thread input", () => {
  it("runs a person's Turn in a Thread after its parent's task", async () => {
    const harness = await createHarness(getAppContext());
    try {
      await persistThreadStateById(getAppContext(), slackParentConversationId, {
        conversation: {
          ...coerceThreadConversationState({}),
          messages: [
            {
              author: { userName: "dana" },
              createdAtMs: 1_000,
              id: "root-message-1",
              role: "user",
              text: "Ship the migration before the backfill.",
            },
          ],
        },
      });
      const threadId = await startFinishedThread(getAppContext(), harness);

      await expect(
        sendPersonMessage(getAppContext(), harness, threadId, "person-1"),
      ).resolves.toMatchObject({ status: "accepted" });
      await harness.process(threadId);

      const [parentRun, personRun] = harness.runs;
      expect(parentRun).toMatchObject({
        actor: slackSpawnInput.actor,
        source: { kind: "parent_message" },
      });
      // The person's Turn uses the Thread's own Destination and Location,
      // copies of its root's. Tool wiring reads its agent tools from
      // `turnBehavior`.
      expect(personRun).toMatchObject({
        actor: webTestActor,
        destination: slackDestination,
        // Not a Slack run: only a root delivers to its Location.
        surface: "api",
      });
      // A Thread is its own agent: its context is its own history, never the
      // root's Messages.
      const prompt = buildPromptInput({
        instruction: personRun!.instruction,
      });
      expect(JSON.stringify([personRun!.instruction, prompt])).not.toContain(
        "Ship the migration before the backfill.",
      );
      expect(personRun?.source.kind).toBe("web");
      expect(personRun?.location).toEqual(parentRun?.location);

      const thread = await harness.conversationStore.get({
        conversationId: threadId,
      });
      expect(thread).toMatchObject({
        destination: slackDestination,
        kind: "thread",
      });
      // The parent task's Turn ended its work with `noReply`, so the parent
      // has its result. The person's Turn sends the parent nothing.
      const parentWork = await getConversationWorkState({
        conversationId: slackParentConversationId,
        state: harness.state,
      });
      expect(
        (parentWork?.messages ?? []).map((message) => message.input.text),
      ).toEqual([expect.stringMatching(/^<agent-result [^>]*status="done"/)]);
    } finally {
      await harness.close();
    }
  });

  it("runs a person's Turn in a Thread with no visibility as its root's, else private", async () => {
    const harness = await createHarness(getAppContext());
    try {
      const threadId = await startFinishedThread(getAppContext(), harness);
      // A writer of an older deploy leaves the tree null. Missing visibility
      // is private.
      await getAppContext()
        .sql.db()
        .update(juniorConversations)
        .set({ visibility: null });

      await expect(
        sendPersonMessage(getAppContext(), harness, threadId, "person-1"),
      ).resolves.toMatchObject({ status: "accepted" });
      await harness.process(threadId);

      expect(harness.runs.at(-1)).toMatchObject({
        actor: webTestActor,
        source: { kind: "web", visibility: "private" },
      });

      // A Thread with no visibility under a public root runs public.
      await sendPersonMessage(getAppContext(), harness, threadId, "person-2");
      await getAppContext()
        .sql.db()
        .update(juniorConversations)
        .set({ visibility: "public" })
        .where(
          eq(juniorConversations.conversationId, slackParentConversationId),
        );
      await harness.process(threadId);

      expect(harness.runs.at(-1)).toMatchObject({
        source: { kind: "web", visibility: "public" },
      });
    } finally {
      await harness.close();
    }
  });

  it("runs a person's Turn in a Thread under a private web root", async () => {
    const harness = await createHarness(getAppContext());
    try {
      const viewer = await resolveViewerUser(
        getAppContext(),
        webTestActor.email,
      );
      if (!viewer) throw new Error("Expected a web test viewer");
      const root = await createAndEnqueueConversation(
        getAppContext(),
        {
          actor: webActorFromUser(viewer),
          idempotencyKey: "web-root",
          message: "Start the work.",
          visibility: "private",
        },
        {
          conversationStore: harness.conversationStore,
          queue: harness.queue,
          state: harness.state,
        },
      );
      const rootDestination = {
        platform: "local",
        conversationId: root.conversationId,
      } as const;
      const threadId = await startThread(
        getAppContext(),
        harness,
        "thread-spawn",
        {
          parentConversationId: root.conversationId,
        },
      );
      harness.onRun((run) => finishRun(getAppContext(), run));
      await harness.drain(threadId);

      await sendPersonMessage(getAppContext(), harness, threadId, "person-1");
      await harness.process(threadId);

      // The Turn replies in the Thread with the Destination and visibility
      // of its root.
      expect(harness.runs.at(-1)).toMatchObject({
        actor: webTestActor,
        conversationId: threadId,
        destination: rootDestination,
        source: {
          conversationId: threadId,
          kind: "web",
          visibility: "private",
        },
      });
    } finally {
      await harness.close();
    }
  });

  it("resumes a person's Turn in a Thread after sign-in", async () => {
    const harness = await createHarness(getAppContext());
    try {
      const threadId = await startFinishedThread(getAppContext(), harness);
      const personTurnId = await savePersonTurn(getAppContext(), threadId);

      await signInAndWake(harness, threadId, personTurnId);
      const runCount = harness.runs.length;
      await harness.processUntilRun(threadId);

      expect(harness.runs[runCount]).toMatchObject({
        actor: { platform: "web" },
        destination: slackDestination,
        turnId: personTurnId,
      });
      // The wake leaves the Thread's work without a Destination.
      await expect(
        getConversationWorkState({
          conversationId: threadId,
          state: harness.state,
        }),
      ).resolves.not.toHaveProperty("destination");
      expect(harness.otherOpenTurns).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  it("runs the parent's input after the person's Turn it waits behind", async () => {
    const harness = await createHarness(getAppContext());
    try {
      const threadId = await startFinishedThread(getAppContext(), harness);
      // The person's Turn yielded between slices.
      const personTurnId = await savePersonTurn(
        getAppContext(),
        threadId,
        "yield",
      );
      await yieldThreadWork(harness, threadId);
      await sendParentMessage(harness, "call-message");
      const runCount = harness.runs.length;
      await harness.drain(threadId);

      // The person's Turn resumes first. Then the parent's input starts its
      // own Turn.
      const later = harness.runs.slice(runCount);
      expect(later[0]).toMatchObject({
        actor: { platform: "web" },
        turnId: personTurnId,
      });
      expect(later.at(-1)?.source.kind).toBe("parent_message");
      expect(harness.otherOpenTurns).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  it("runs the parent's input apart from a person's in a Thread", async () => {
    const harness = await createHarness(getAppContext());
    try {
      const threadId = await spawnThread(
        getAppContext(),
        harness,
        "call-spawn",
      );
      await sendParentMessage(harness, "call-message");
      await sendPersonMessage(getAppContext(), harness, threadId, "person-1");
      // Each Turn ends blocked on a sign-in that it cannot ask for.
      harness.onRun(endBlocked);
      await harness.drain(threadId);

      // The parent's task and message share one Turn, as the Actor of the
      // parent's Turn. The person's Message runs in a Turn of its own.
      const turnIds = (platform: string) => [
        ...new Set(
          harness.runs
            .filter((run) => run.actor?.platform === platform)
            .map((run) => run.turnId),
        ),
      ];
      expect(turnIds("slack")).toHaveLength(1);
      expect(turnIds("web")).toHaveLength(1);
      const parentRun = harness.runs.find(
        (run) => run.actor?.platform === "slack",
      )!;
      expect(parentRun).toMatchObject({ actor: slackSpawnInput.actor });
      expect(parentRun.instruction.text).toContain("Check the deploy.");
      expect(parentRun.instruction.text).toContain(
        "Also check the retry path.",
      );
      expect(
        harness.runs.find((run) => run.actor?.platform === "web")!.instruction
          .text,
      ).not.toContain("Check the deploy.");
      expect(harness.otherOpenTurns).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  it("ends a person's sign-in pause when the parent's input arrives", async () => {
    const harness = await createHarness(getAppContext());
    try {
      const threadId = await startFinishedThread(getAppContext(), harness);
      const personTurnId = await savePersonTurn(getAppContext(), threadId);

      await sendParentMessage(harness, "call-message");
      await harness.process(threadId);

      // As on a root, new input supersedes a Turn that waits for sign-in,
      // and runs in a Turn of its own.
      expect(harness.runs.at(-1)?.source.kind).toBe("parent_message");
      await expect(
        getTurnRecord(getAppContext(), threadId, personTurnId),
      ).resolves.toMatchObject({ state: "abandoned" });
      await expect(
        getAuthPausedConversationTurnId(getAppContext(), threadId),
      ).resolves.toBeUndefined();
      expect(harness.otherOpenTurns).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  it("recovers a person's Turn in a Thread that lost its worker", async () => {
    const harness = await createHarness(getAppContext());
    try {
      const threadId = await startFinishedThread(getAppContext(), harness);
      const personTurnId = await savePersonTurn(
        getAppContext(),
        threadId,
        "running",
      );
      await expireLostWorker(harness, threadId);
      const runCount = harness.runs.length;
      await harness.processUntilRun(threadId);

      // As on a root, the recovery wake resumes the open Turn.
      expect(harness.runs[runCount]).toMatchObject({
        actor: { platform: "web" },
        turnId: personTurnId,
      });
      expect(harness.otherOpenTurns).toEqual([]);
    } finally {
      await harness.close();
    }
  });
});
