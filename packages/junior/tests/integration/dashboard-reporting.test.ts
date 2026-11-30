import { getAppContext } from "@/app/context";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFreshAppContext } from "../fixtures/app-context";
import { signedInViewer } from "../fixtures/user";
import { readConversationDetail } from "@/api/conversations/detail";
import { readConversationFeedFromSql } from "@/api/conversations/list";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { purgeConversation } from "@/chat/conversations/retention";
import { historyItemFromPiMessage } from "@/core/history/items";
import type { PiMessage } from "@/chat/pi/messages";
import { createPostgresJuniorSqlExecutor } from "@/db/postgres";
import {
  juniorConversationEvents,
  juniorConversations,
  juniorIdentities,
} from "@/db/schema";
import { deferred } from "../fixtures/conversation-work";
import {
  appendVisibleHistory,
  createChild,
  recordRoot,
  requireDetail,
  waitUntilApplicationWaitsOnLock,
} from "../fixtures/dashboard-reporting";
import { resetTestEnv } from "../fixtures/stub-env";

const ORIGINAL_ENV = { ...process.env };
const TEST_DATABASE_URL = ORIGINAL_ENV["DATABASE_URL"];

if (!TEST_DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is required for dashboard reporting integration tests",
  );
}

describe("dashboard canonical event reporting", () => {
  beforeEach(async () => {
    resetTestEnv({
      DATABASE_URL: TEST_DATABASE_URL,
      JUNIOR_STATE_ADAPTER: "memory",
    });
    vi.resetModules();
    await installFreshAppContext();
  });

  afterEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });

  it("returns one ordered safe event log without legacy detail projections", async () => {
    const conversationId = "slack:C-reporting:canonical-detail";
    await recordRoot(getAppContext(), conversationId, "public");
    await appendVisibleHistory(getAppContext(), conversationId);

    const detail = await requireDetail(getAppContext(), conversationId);

    expect(detail.eventHistory).toEqual({ status: "available" });
    expect(detail.displayTitle).toBe("Canonical event report");
    expect(detail.modelUsage).toEqual([
      {
        modelId: "openai/gpt-5",
        usage: expect.objectContaining({
          inputTokens: 10,
          outputTokens: 2,
          cachedInputTokens: 3,
        }),
      },
    ]);
    expect(detail.events.map((event) => event.data)).toEqual([
      {
        type: "message",
        messageId: `${conversationId}:visible`,
        role: "assistant",
        text: "Visible answer",
      },
      {
        type: "assistant_message",
        parts: [],
      },
      {
        type: "tool_calls",
        calls: [
          {
            toolCallId: `${conversationId}:tool-call`,
            name: "search",
            status: "running",
            startedSeq: 2,
            startedAt: "1970-01-01T00:00:00.012Z",
          },
        ],
      },
      {
        type: "tool_calls",
        calls: [
          {
            toolCallId: `${conversationId}:tool-call`,
            name: "search",
            status: "running",
            startedSeq: 3,
            startedAt: "1970-01-01T00:00:00.012Z",
            input: { query: "visible tool query" },
          },
        ],
        assistant: {
          parts: [
            { type: "reasoning", text: "Inspect the tool request." },
            {
              type: "tool_call",
              toolCallId: `${conversationId}:tool-call`,
            },
          ],
        },
      },
      {
        type: "tool_calls",
        calls: [
          {
            toolCallId: `${conversationId}:tool-call`,
            name: "search",
            status: "completed",
            startedSeq: 2,
            startedAt: "1970-01-01T00:00:00.012Z",
            output: "model-visible result",
          },
        ],
      },
      {
        type: "turn_lifecycle",
        turnId: `${conversationId}:turn`,
        state: "started",
        inputMessageIds: [`${conversationId}:visible`],
      },
      {
        type: "turn_lifecycle",
        turnId: `${conversationId}:turn`,
        state: "succeeded",
      },
      {
        type: "subagent",
        startedSeq: 7,
        startedAt: "1970-01-01T00:00:00.017Z",
        childConversationId: `${conversationId}:child`,
        childKind: "task",
        subagentKind: "review",
        status: "running",
      },
      {
        type: "subagent",
        startedSeq: 7,
        startedAt: "1970-01-01T00:00:00.017Z",
        childConversationId: `${conversationId}:child`,
        childKind: "task",
        subagentKind: "review",
        status: "completed",
      },
      {
        type: "compaction",
        modelId: "private-model-id",
        summary: "Continue monitoring CI.",
      },
    ]);
    const eventSeqs = detail.events.map((event) => event.seq);
    expect(eventSeqs).toEqual(eventSeqs.slice().sort((a, b) => a - b));
    expect(JSON.stringify(detail)).not.toContain(
      "private model-only duplicate",
    );
    expect(JSON.stringify(detail)).not.toContain(
      "Private replacement context.",
    );
    expect(JSON.stringify(detail)).not.toContain(
      "More private replacement context.",
    );
    expect(JSON.stringify(detail)).toContain("private-model-id");
    // Stored handoff and Turn route events from retired releases are skipped.
    for (const retired of [
      "private-handoff-model-id",
      "private-routed-model-id",
      "Fix the remaining test.",
    ]) {
      expect(JSON.stringify(detail)).not.toContain(retired);
    }
    for (const removed of [
      "activity",
      "contextEvents",
      "modelId",
      "reasoningLevel",
      "transcript",
      "transcriptAvailable",
      "transcriptMetadata",
      "transcriptMessageCount",
    ]) {
      expect(detail).not.toHaveProperty(removed);
    }
  });

  it("redacts visible content for a private root while retaining structure", async () => {
    const conversationId = "slack:C-reporting:private-detail";
    await recordRoot(getAppContext(), conversationId, "private");
    await appendVisibleHistory(getAppContext(), conversationId);

    const detail = await requireDetail(getAppContext(), conversationId);

    expect(detail.eventHistory).toEqual({
      status: "redacted",
      reason: "non_public_conversation",
    });
    expect(detail.events[0]?.data).toEqual({
      type: "message",
      messageId: `${conversationId}:visible`,
      role: "assistant",
      redacted: true,
    });
    // Text-only calls retain diagnostics without exposing model-only text.
    expect(detail.events[1]).toMatchObject({
      seq: 1,
      data: { type: "assistant_message", parts: [] },
      model: { modelId: "openai/gpt-5" },
      modelCall: {
        provider: "openai",
        api: "responses",
        stopReason: "stop",
        usage: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 3 },
      },
    });
    expect(detail.events[2]?.data).toEqual({
      type: "tool_calls",
      calls: [
        {
          toolCallId: `${conversationId}:tool-call`,
          name: "search",
          status: "running",
          startedSeq: 2,
          startedAt: "1970-01-01T00:00:00.012Z",
        },
      ],
    });
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain("Visible answer");
    expect(serialized).not.toContain("private model-only duplicate");
    expect(serialized).not.toContain("Inspect the tool request.");
    expect(serialized).not.toContain("visible tool query");
    expect(serialized).not.toContain("model-visible result");
    expect(serialized).not.toContain('"matches":2');
  });

  it("exposes a private root and child only to a verified participant", async () => {
    const rootConversationId = "slack:C-reporting:private-owner-root";
    const childConversationId = "child:reporting-private-owner";
    await recordRoot(getAppContext(), rootConversationId, "private", {
      slackUserId: "U-owner",
      teamId: "TREPORTING",
      email: "Owner@Example.com",
    });
    const { resolveViewerUser } = await import("@/chat/plugins/viewer");
    const rootViewer = await resolveViewerUser(
      getAppContext(),
      "owner@example.com",
    );
    expect(rootViewer).toBeDefined();
    await appendVisibleHistory(
      getAppContext(),
      rootConversationId,
      "Private owner answer",
    );
    await createChild(getAppContext(), {
      childConversationId,
      parentConversationId: rootConversationId,
    });
    await expect(
      requireDetail(getAppContext(), rootConversationId),
    ).resolves.toMatchObject({
      eventHistory: { status: "redacted" },
      isParticipant: false,
    });
    expect(
      await readConversationDetail(getAppContext(), rootConversationId, {
        viewer: await signedInViewer(getAppContext(), "other@example.com"),
      }),
    ).toMatchObject({
      eventHistory: { status: "redacted" },
      isParticipant: false,
    });
    const rootParticipantDetail = await readConversationDetail(
      getAppContext(),
      rootConversationId,
      { viewer: await signedInViewer(getAppContext(), " owner@example.COM ") },
    );
    expect(rootParticipantDetail).toMatchObject({
      displayTitle: "Canonical event report",
      isParticipant: true,
    });
    expect(rootParticipantDetail?.events[0]?.data).toMatchObject({
      text: "Private owner answer",
    });
    const rootParticipantSummary = (
      await readConversationFeedFromSql(getAppContext(), {
        viewer: rootViewer!,
      })
    ).conversations.find(
      (conversation) => conversation.conversationId === rootConversationId,
    );
    expect(rootParticipantSummary).toBeDefined();
    expect(rootParticipantSummary).toMatchObject({
      isPriority: expect.any(Boolean),
    });
    // Feed-only Priority/work fields are absent on detail reports.
    expect(rootParticipantDetail).toMatchObject({
      conversationId: rootParticipantSummary!.conversationId,
      cumulativeDurationMs: rootParticipantSummary!.cumulativeDurationMs,
      displayTitle: rootParticipantSummary!.displayTitle,
      isParticipant: rootParticipantSummary!.isParticipant,
      lastProgressAt: rootParticipantSummary!.lastProgressAt,
      lastSeenAt: rootParticipantSummary!.lastSeenAt,
      startedAt: rootParticipantSummary!.startedAt,
      status: rootParticipantSummary!.status,
      surface: rootParticipantSummary!.surface,
    });
    const childParticipantDetail = await readConversationDetail(
      getAppContext(),
      childConversationId,
      { viewer: rootViewer! },
    );
    expect(childParticipantDetail).toMatchObject({ isParticipant: true });
    expect(childParticipantDetail?.events[0]?.data).toMatchObject({
      text: "Child answer",
    });

    await getAppContext()
      .sql.db()
      .update(juniorIdentities)
      .set({ emailVerified: false })
      .where(eq(juniorIdentities.providerSubjectId, "U-owner"));
    expect(
      await readConversationDetail(getAppContext(), rootConversationId, {
        viewer: rootViewer!,
      }),
    ).toMatchObject({
      eventHistory: { status: "available" },
      isParticipant: true,
    });
  });

  it("authorizes children from their persisted root and rejects forged or malformed lineage", async () => {
    const publicRoot = "slack:C-reporting:public-root";
    const publicChild = "child:reporting-public";
    await recordRoot(getAppContext(), publicRoot, "public");
    await createChild(getAppContext(), {
      childConversationId: publicChild,
      parentConversationId: publicRoot,
    });
    expect(
      (await requireDetail(getAppContext(), publicChild)).eventHistory,
    ).toEqual({
      status: "available",
    });
    const { getAppContext: getFreshAppContext } = await import("@/app/context");
    const { resolveViewerUser } = await import("@/chat/plugins/viewer");

    const privateRoot = "slack:C-reporting:private-root";
    const privateChild = "child:reporting-private";
    await recordRoot(getAppContext(), privateRoot, "private");
    await createChild(getAppContext(), {
      childConversationId: privateChild,
      parentConversationId: privateRoot,
    });
    await getFreshAppContext().stores.conversations.recordActivity({
      conversationId: privateChild,
      channelName: "forged-public-child-channel",
      destination: {
        platform: "slack",
        teamId: "TREPORTING",
        channelId: "CFORGEDCHILD",
      },
      title: "Forged public child title",
      visibility: "public",
    });
    const privateChildDetail = await requireDetail(
      getAppContext(),
      privateChild,
    );
    expect(privateChildDetail.eventHistory.status).toBe("redacted");
    expect(JSON.stringify(privateChildDetail)).not.toContain(
      "Forged public child title",
    );
    expect(JSON.stringify(privateChildDetail)).not.toContain(
      "forged-public-child-channel",
    );

    const cyclicRoot = "slack:C-reporting:cyclic-private-root";
    const cyclicChild = "child:reporting-cyclic-private";
    await recordRoot(getAppContext(), cyclicRoot, "private", {
      slackUserId: "U-cyclic-owner",
      teamId: "TREPORTING",
      email: "cyclic-owner@example.com",
    });
    await appendVisibleHistory(
      getAppContext(),
      cyclicRoot,
      "Cyclic private answer",
    );
    await createChild(getAppContext(), {
      childConversationId: cyclicChild,
      parentConversationId: cyclicRoot,
    });
    await getFreshAppContext()
      .sql.db()
      .update(juniorConversations)
      // The forged child has no visibility, which reads as private.
      .set({
        kind: "task",
        parentConversationId: cyclicChild,
        visibility: null,
      })
      .where(eq(juniorConversations.conversationId, cyclicRoot));

    await expect(
      readConversationDetail(getFreshAppContext(), cyclicRoot, {
        viewer: await signedInViewer(
          getAppContext(),
          "cyclic-owner@example.com",
        ),
      }),
    ).resolves.toMatchObject({
      eventHistory: { status: "redacted" },
      isParticipant: false,
    });

    const destinationlessRoot = "slack:C-reporting:destinationless-root";
    await recordRoot(getAppContext(), destinationlessRoot, "private", {
      slackUserId: "U-destinationless-owner",
      teamId: "TREPORTING",
      email: "destinationless-owner@example.com",
    });
    await appendVisibleHistory(
      getAppContext(),
      destinationlessRoot,
      "Destinationless private answer",
    );
    await getFreshAppContext()
      .sql.db()
      .update(juniorConversations)
      .set({ destinationId: null })
      .where(eq(juniorConversations.conversationId, destinationlessRoot));

    const destinationlessViewer = await resolveViewerUser(
      getFreshAppContext(),
      "destinationless-owner@example.com",
    );
    expect(destinationlessViewer).toBeDefined();
    await expect(
      readConversationDetail(getFreshAppContext(), destinationlessRoot, {
        viewer: destinationlessViewer!,
      }),
    ).resolves.toMatchObject({
      eventHistory: { status: "available" },
      isParticipant: true,
    });
    const destinationlessSummary = (
      await readConversationFeedFromSql(getFreshAppContext(), {
        viewer: destinationlessViewer!,
      })
    ).conversations.find(
      (conversation) => conversation.conversationId === destinationlessRoot,
    );
    expect(destinationlessSummary).toMatchObject({
      displayTitle: "Canonical event report",
      isParticipant: true,
    });

    const foreignRoot = "slack:C-reporting:foreign-private-root";
    const malformedTopLevel = "slack:C-reporting:malformed-top-level";
    await recordRoot(getAppContext(), foreignRoot, "private", {
      slackUserId: "U-foreign-owner",
      teamId: "TREPORTING",
      email: "foreign-owner@example.com",
    });
    await recordRoot(getAppContext(), malformedTopLevel, "private");
    await appendVisibleHistory(
      getAppContext(),
      malformedTopLevel,
      "Malformed private answer",
    );
    await getFreshAppContext()
      .sql.db()
      .update(juniorConversations)
      .set({ rootConversationId: foreignRoot })
      .where(eq(juniorConversations.conversationId, malformedTopLevel));

    const foreignViewer = await resolveViewerUser(
      getFreshAppContext(),
      "foreign-owner@example.com",
    );
    expect(foreignViewer).toBeDefined();
    await expect(
      readConversationDetail(getFreshAppContext(), malformedTopLevel, {
        viewer: foreignViewer!,
      }),
    ).resolves.toMatchObject({
      eventHistory: { status: "redacted" },
      isParticipant: false,
    });
    const malformedSummary = (
      await readConversationFeedFromSql(getFreshAppContext(), {
        viewer: foreignViewer!,
      })
    ).conversations.find(
      (conversation) => conversation.conversationId === malformedTopLevel,
    );
    expect(malformedSummary).toBeUndefined();
  });

  it("lets requested-row expiry win and stamps both root and child purges", async () => {
    const rootConversationId = "slack:C-reporting:purged-root";
    const childConversationId = "child:reporting-purged";
    await recordRoot(getAppContext(), rootConversationId, "public");
    await createChild(getAppContext(), {
      childConversationId,
      parentConversationId: rootConversationId,
    });
    await appendVisibleHistory(getAppContext(), rootConversationId);
    // The root and its child each made one call.
    expect(
      (await requireDetail(getAppContext(), rootConversationId)).modelUsage,
    ).toEqual([
      {
        modelId: "openai/gpt-5",
        usage: expect.objectContaining({ totalTokens: 30 }),
      },
    ]);
    const { getAppContext: getFreshAppContext } = await import("@/app/context");

    await purgeConversation(getFreshAppContext(), rootConversationId, {
      nowMs: 50,
    });

    for (const conversationId of [rootConversationId, childConversationId]) {
      const detail = await requireDetail(getAppContext(), conversationId);
      expect(detail.eventHistory).toEqual({
        status: "expired",
        expiredAt: new Date(50).toISOString(),
      });
      expect(detail.events).toEqual([]);
      expect(detail.modelUsage).toBeUndefined();
    }

    // New events after a purge start the totals again.
    // @ts-expect-error non-overlapping boundary cast; rule forbids as-unknown-as chains
    const laterMessage = {
      role: "assistant",
      api: "responses",
      provider: "openai",
      model: "gpt-5",
      content: [],
      stopReason: "stop",
      timestamp: 60,
      usage: { totalTokens: 4 },
    } as PiMessage;
    await getFreshAppContext().stores.events.append(rootConversationId, [
      {
        data: historyItemFromPiMessage(laterMessage, { authority: "context" }),
        createdAtMs: 60,
      },
    ]);
    expect(
      (await requireDetail(getAppContext(), rootConversationId)).modelUsage,
    ).toEqual([{ modelId: "openai/gpt-5", usage: { totalTokens: 4 } }]);
  });

  it("deletes child events when an append wins before tree purge", async () => {
    const rootConversationId = "slack:C-reporting:append-purge-root";
    const childConversationId = "child:reporting-append-purge";
    await recordRoot(getAppContext(), rootConversationId, "public");
    await createChild(getAppContext(), {
      childConversationId,
      parentConversationId: rootConversationId,
    });

    const blocker = createPostgresJuniorSqlExecutor({
      applicationName: "junior-append-purge-table-blocker",
      connectionString: TEST_DATABASE_URL,
    });
    const observer = createPostgresJuniorSqlExecutor({
      applicationName: "junior-append-purge-observer",
      connectionString: TEST_DATABASE_URL,
    });
    const writer = createPostgresJuniorSqlExecutor({
      applicationName: "junior-append-purge-writer",
      connectionString: TEST_DATABASE_URL,
    });
    const purger = createPostgresJuniorSqlExecutor({
      applicationName: "junior-append-purge-purger",
      connectionString: TEST_DATABASE_URL,
    });
    const tablesLocked = deferred();
    const releaseTables = deferred();
    const blockerDone = blocker.transaction(async () => {
      await blocker.execute(
        "LOCK TABLE junior_conversation_events IN ACCESS EXCLUSIVE MODE",
      );
      tablesLocked.resolve();
      await releaseTables.promise;
    });

    try {
      await tablesLocked.promise;
      const completionOrder: string[] = [];
      const writerPromise = createSqlConversationEventStore(
        writer,
        getAppContext().state,
      )
        .append(childConversationId, [
          {
            data: {
              type: "message",
              messageId: "concurrent-child-message",
              role: "assistant",
              text: "concurrent physical child payload",
            },
            createdAtMs: Date.now(),
          },
        ])
        .then(() => completionOrder.push("writer"));
      await waitUntilApplicationWaitsOnLock(
        observer,
        "junior-append-purge-writer",
        "junior_conversation_events",
      );

      const purgePromise = purgeConversation(
        { ...getAppContext(), sql: purger },
        rootConversationId,
        {
          nowMs: Date.now(),
        },
      ).then(() => completionOrder.push("purge"));
      await waitUntilApplicationWaitsOnLock(
        observer,
        "junior-append-purge-purger",
        "pg_advisory_xact_lock",
      );
      expect(completionOrder).toEqual([]);

      releaseTables.resolve();
      await blockerDone;
      await Promise.all([writerPromise, purgePromise]);
      expect(completionOrder).toEqual(["writer", "purge"]);

      for (const conversationId of [rootConversationId, childConversationId]) {
        const events = await observer
          .db()
          .select()
          .from(juniorConversationEvents)
          .where(eq(juniorConversationEvents.conversationId, conversationId));
        expect(events).toEqual([]);
      }
    } finally {
      releaseTables.resolve();
      await blockerDone.catch(() => undefined);
      await Promise.all([
        blocker.close(),
        observer.close(),
        writer.close(),
        purger.close(),
      ]);
    }
  }, 15_000);
});
