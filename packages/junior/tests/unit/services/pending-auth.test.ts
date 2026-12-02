import { describe, expect, it } from "vitest";
import { createLocalSource } from "@sentry/junior-plugin-api";
import {
  abandonReplacedPendingAuth,
  canReusePendingAuthLink,
} from "@/chat/services/pending-auth";
import type { ConversationPendingAuthState } from "@/chat/state/conversation";
import {
  getTurnRecord,
  upsertTurnRecord,
} from "@/chat/task-execution/turn-cursor";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();
const CONVERSATION_ID = "local:cli:conversation-1";

const NOW = 1_700_000_000_000;
const REUSE_WINDOW_MS = 10 * 60 * 1000;

function pendingAuth(
  overrides: Partial<{
    kind: "mcp" | "plugin";
    provider: string;
    actorId: string;
    sessionId: string;
    linkSentAtMs: number;
  }> = {},
): ConversationPendingAuthState {
  const { kind = "mcp", ...rest } = overrides;
  const value = {
    provider: "eval-auth",
    actorId: "U123",
    sessionId: "run_1",
    linkSentAtMs: NOW - 60_000,
    ...rest,
  };
  return kind === "mcp"
    ? { ...value, authSessionId: "auth-session-1", kind }
    : { ...value, kind };
}

function pendingAuthState(sessionId: string): ConversationPendingAuthState {
  return {
    kind: "plugin",
    provider: "eval-auth",
    actorId: "U123",
    sessionId,
    linkSentAtMs: NOW,
  };
}

describe("canReusePendingAuthLink", () => {
  it("reuses a fresh link within the reuse window", () => {
    expect(
      canReusePendingAuthLink({
        kind: "mcp",
        provider: "eval-auth",
        actorId: "U123",
        sessionId: "run_1",
        pendingAuth: pendingAuth({ linkSentAtMs: NOW - 60_000 }),
        nowMs: NOW,
      }),
    ).toBe(true);
  });

  it("reuses a link one millisecond before the window expires", () => {
    expect(
      canReusePendingAuthLink({
        kind: "mcp",
        provider: "eval-auth",
        actorId: "U123",
        sessionId: "run_1",
        pendingAuth: pendingAuth({
          linkSentAtMs: NOW - REUSE_WINDOW_MS + 1,
        }),
        nowMs: NOW,
      }),
    ).toBe(true);
  });

  it("issues a fresh link once the reuse window has elapsed", () => {
    expect(
      canReusePendingAuthLink({
        kind: "mcp",
        provider: "eval-auth",
        actorId: "U123",
        sessionId: "run_1",
        pendingAuth: pendingAuth({ linkSentAtMs: NOW - REUSE_WINDOW_MS }),
        nowMs: NOW,
      }),
    ).toBe(false);
  });

  it("does not reuse a link from a different actor or provider", () => {
    expect(
      canReusePendingAuthLink({
        kind: "mcp",
        provider: "eval-auth",
        actorId: "U999",
        sessionId: "run_1",
        pendingAuth: pendingAuth(),
        nowMs: NOW,
      }),
    ).toBe(false);

    expect(
      canReusePendingAuthLink({
        kind: "mcp",
        provider: "other-provider",
        actorId: "U123",
        sessionId: "run_1",
        pendingAuth: pendingAuth(),
        nowMs: NOW,
      }),
    ).toBe(false);
  });

  it("does not reuse an MCP link for a plugin pause (or vice versa)", () => {
    expect(
      canReusePendingAuthLink({
        kind: "plugin",
        provider: "eval-auth",
        actorId: "U123",
        sessionId: "run_1",
        pendingAuth: pendingAuth({ kind: "mcp" }),
        nowMs: NOW,
      }),
    ).toBe(false);
  });

  it("does not reuse a link from a different session", () => {
    expect(
      canReusePendingAuthLink({
        kind: "mcp",
        provider: "eval-auth",
        actorId: "U123",
        sessionId: "run_2",
        pendingAuth: pendingAuth(),
        nowMs: NOW,
      }),
    ).toBe(false);
  });

  it("returns false when there is no pending auth record", () => {
    expect(
      canReusePendingAuthLink({
        kind: "mcp",
        provider: "eval-auth",
        actorId: "U123",
        sessionId: "run_1",
        nowMs: NOW,
      }),
    ).toBe(false);
  });
});

describe("abandonReplacedPendingAuth", () => {
  it("abandons a prior blocked session after replacement succeeds", async () => {
    await upsertTurnRecord(testApp(), {
      conversationId: CONVERSATION_ID,
      turnId: "run_old",
      sliceId: 1,
      source: createLocalSource(CONVERSATION_ID),
      state: "paused",
      resumeReason: "auth",
      piMessages: [],
    });

    await abandonReplacedPendingAuth(testApp(), {
      conversationId: CONVERSATION_ID,
      previousPendingAuth: pendingAuthState("run_old"),
      nextPendingAuth: pendingAuthState("run_new"),
    });

    expect(
      await getTurnRecord(testApp(), CONVERSATION_ID, "run_old"),
    ).toMatchObject({
      state: "abandoned",
      errorMessage:
        "Abandoned by a newer auth-blocked request in the same conversation.",
    });
  });
});
