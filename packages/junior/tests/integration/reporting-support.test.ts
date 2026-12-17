import type { AppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFreshAppContext } from "../fixtures/app-context";
import { resetTestEnv } from "../fixtures/stub-env";

const ORIGINAL_ENV = { ...process.env };
const TEST_DATABASE_URL = ORIGINAL_ENV["DATABASE_URL"];

if (!TEST_DATABASE_URL) {
  throw new Error("DATABASE_URL is required for reporting integration tests");
}

describe("reporting support", () => {
  let app: AppContext;
  beforeEach(async () => {
    resetTestEnv({
      DATABASE_URL: TEST_DATABASE_URL,
      JUNIOR_STATE_ADAPTER: "memory",
    });
    app = await createFreshAppContext();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
  });

  it("lists recent conversations through the conversation reporting API", async () => {
    const { readThreadFeed } = await import("@/threads/list");
    const threadId = "slack:C-reporting-support:plugin-feed";

    await app.stores.conversations.recordActivity({
      threadId,
      channelName: "reporting-support-incidents",
      destination: {
        platform: "slack",
        teamId: "TREPORTSUPPORT",
        channelId: "CREPORTSUPPORT",
      },
      nowMs: Date.now(),
      source: "slack",
      title: "Reporting support incident",
      visibility: "public",
    });

    const summary = (await readThreadFeed(app)).threads.find(
      (item) => item.threadId === threadId,
    );
    expect(summary).toMatchObject({
      channelName: "reporting-support-incidents",
      threadId,
      displayTitle: expect.any(String),
      surface: "slack",
      status: "idle",
    });
  });

  it("mirrors local turn sessions into the SQL conversation store", async () => {
    const { recordTurnSummary } =
      await import("@/chat/task-execution/turn-cursor");
    const threadId = "local:reporting-support:run";

    await recordTurnSummary(app, {
      threadId,
      destination: { platform: "local", threadId },
      turnId: "reporting-support-local-turn",
      sliceId: 1,
      state: "completed",
      surface: "internal",
      ttlMs: 60_000,
    });

    await expect(
      app.stores.conversations.get({ threadId }),
    ).resolves.toMatchObject({ threadId, source: "local" });
  });

  it.each([
    {
      name: "a G-prefixed private conversation",
      threadId: "slack:GREPORTSUPPORT:private",
      channelId: "GREPORTSUPPORT",
      channelName: "reporting-support-private-room",
      title: "Reporting support sensitive escalation",
      visibility: undefined,
    },
    {
      name: "a source-confirmed private C-prefixed conversation",
      threadId: "slack:C-reporting-support:confirmed-private",
      channelId: "CREPORTSUPPORTPRIV",
      channelName: "reporting-support-stealth-project",
      title: "Reporting support stealth planning",
      visibility: "private" as const,
    },
    {
      name: "a C-prefixed conversation without confirmed public visibility",
      threadId: "slack:C-reporting-support:unknown",
      channelId: "CREPORTSUPPORTUNK",
      channelName: "reporting-support-maybe-private-room",
      title: "Reporting support private by default",
      visibility: undefined,
    },
  ])("redacts $name", async (testCase) => {
    const { readThreadFeed } = await import("@/threads/list");

    await app.stores.conversations.recordActivity({
      threadId: testCase.threadId,
      channelName: testCase.channelName,
      destination: {
        platform: "slack" as const,
        teamId: "TREPORTSUPPORT",
        channelId: testCase.channelId,
      },
      nowMs: Date.now(),
      source: "slack",
      title: testCase.title,
      ...(testCase.visibility
        ? { visibility: testCase.visibility }
        : undefined),
    });

    const summaries = (await readThreadFeed(app)).threads;
    const serialized = JSON.stringify(summaries);
    const summary = summaries.find(
      (item) => item.threadId === testCase.threadId,
    );

    expect(serialized).not.toContain(testCase.channelName);
    expect(serialized).not.toContain(testCase.title);
    expect(summary).toMatchObject({
      threadId: testCase.threadId,
      channelName: "Private Thread",
      channelNameRedacted: true,
      displayTitle: "Private Thread",
    });
  });
});
