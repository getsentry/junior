import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SlackAdapter } from "@chat-adapter/slack";
import {
  createSlackAdapterAssistantStatusSession,
  makeAssistantStatus,
} from "@/chat/slack/assistant-thread/status";
import { SLACK_ASSISTANT_ACTIVE_STATUS } from "@/chat/slack/assistant-thread/status-send";
import { createJuniorSlackAdapter } from "@/chat/slack/adapter";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../../msw/handlers/slack-api";

const SIGNING_SECRET = "test-signing-secret";
const DEFAULT_BOT_TOKEN = "xoxb-default";
const TEAM_BOT_TOKEN = "xoxb-team";
const BOT_USER_ID = "U0BOT";
const DM_CHANNEL_ID = "D12345";
const THREAD_TS = "1700000000.000001";
const INITIAL_LOADING_MESSAGE = "Consulting the orb";
const MIN_VISIBLE_MS = 1200;

interface FakeTimer {
  id: number;
  runAt: number;
  callback: () => void;
  canceled: boolean;
}

function createFakeScheduler() {
  let nowMs = 0;
  let nextId = 1;
  const timers: FakeTimer[] = [];

  const now = () => nowMs;

  const setTimer = (
    callback: () => void,
    delayMs: number,
  ): ReturnType<typeof setTimeout> => {
    const timer: FakeTimer = {
      id: nextId++,
      runAt: nowMs + delayMs,
      callback,
      canceled: false,
    };
    timers.push(timer);
    // @ts-expect-error non-overlapping boundary cast; rule forbids as-unknown-as chains
    return timer.id as ReturnType<typeof setTimeout>;
  };

  const clearTimer = (timer: ReturnType<typeof setTimeout>) => {
    // @ts-expect-error non-overlapping boundary cast; rule forbids as-unknown-as chains
    const id = timer as number;
    const entry = timers.find((candidate) => candidate.id === id);
    if (entry) {
      entry.canceled = true;
    }
  };

  const advance = (ms: number) => {
    nowMs += ms;
    let ran = true;
    while (ran) {
      ran = false;
      for (const timer of timers) {
        if (!timer.canceled && timer.runAt <= nowMs) {
          timer.canceled = true;
          timer.callback();
          ran = true;
        }
      }
    }
  };

  return {
    now,
    setTimer,
    clearTimer,
    advance,
  };
}

async function flushAsyncWork(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function createAdapter(): SlackAdapter & {
  withBotToken<T>(token: string, fn: () => T): T;
} {
  return createJuniorSlackAdapter({
    botToken: DEFAULT_BOT_TOKEN,
    botUserId: BOT_USER_ID,
    signingSecret: SIGNING_SECRET,
  });
}

describe("Slack contract: assistant status auth", () => {
  beforeEach(() => {
    resetSlackApiMockState();
  });

  afterEach(() => {
    resetSlackApiMockState();
  });

  it("binds the active Slack token when creating the assistant status session", async () => {
    const adapter = createAdapter();
    const status = adapter.withBotToken(TEAM_BOT_TOKEN, () =>
      createSlackAdapterAssistantStatusSession({
        minVisibleMs: MIN_VISIBLE_MS,
        channelId: DM_CHANNEL_ID,
        threadTs: THREAD_TS,
        getSlackAdapter: () => adapter,
        loadingMessages: [INITIAL_LOADING_MESSAGE],
        random: () => 0,
      }),
    );

    status.update();
    await flushAsyncWork();

    expect(getCapturedSlackApiCalls("assistant.threads.setStatus")).toEqual([
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: `Bearer ${TEAM_BOT_TOKEN}`,
        }),
        params: expect.objectContaining({
          channel_id: DM_CHANNEL_ID,
          thread_ts: THREAD_TS,
          status: SLACK_ASSISTANT_ACTIVE_STATUS,
          loading_messages: [INITIAL_LOADING_MESSAGE],
        }),
      }),
    ]);
  });

  it("reuses the bound Slack token for delayed progress updates", async () => {
    const adapter = createAdapter();
    const scheduler = createFakeScheduler();
    const reporter = adapter.withBotToken(TEAM_BOT_TOKEN, () =>
      createSlackAdapterAssistantStatusSession({
        minVisibleMs: MIN_VISIBLE_MS,
        channelId: DM_CHANNEL_ID,
        threadTs: THREAD_TS,
        getSlackAdapter: () => adapter,
        loadingMessages: [INITIAL_LOADING_MESSAGE],
        now: scheduler.now,
        setTimer: scheduler.setTimer,
        clearTimer: scheduler.clearTimer,
        random: () => 0,
      }),
    );

    reporter.update();
    await flushAsyncWork();
    reporter.update(makeAssistantStatus("searching", "sources"));

    scheduler.advance(MIN_VISIBLE_MS);
    await flushAsyncWork();

    expect(getCapturedSlackApiCalls("assistant.threads.setStatus")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          headers: expect.objectContaining({
            authorization: `Bearer ${TEAM_BOT_TOKEN}`,
          }),
          params: expect.objectContaining({
            channel_id: DM_CHANNEL_ID,
            thread_ts: THREAD_TS,
            status: SLACK_ASSISTANT_ACTIVE_STATUS,
            loading_messages: [INITIAL_LOADING_MESSAGE],
          }),
        }),
        expect.objectContaining({
          headers: expect.objectContaining({
            authorization: `Bearer ${TEAM_BOT_TOKEN}`,
          }),
          params: expect.objectContaining({
            channel_id: DM_CHANNEL_ID,
            thread_ts: THREAD_TS,
            status: SLACK_ASSISTANT_ACTIVE_STATUS,
            loading_messages: ["Searching sources"],
          }),
        }),
      ]),
    );
  });
  it("refreshes the status until release, then stops and leaves it", async () => {
    const adapter = createAdapter();
    const scheduler = createFakeScheduler();
    const status = createSlackAdapterAssistantStatusSession({
      minVisibleMs: MIN_VISIBLE_MS,
      channelId: DM_CHANNEL_ID,
      threadTs: THREAD_TS,
      getSlackAdapter: () => adapter,
      loadingMessages: [INITIAL_LOADING_MESSAGE],
      now: scheduler.now,
      setTimer: scheduler.setTimer,
      clearTimer: scheduler.clearTimer,
      random: () => 0,
    });

    status.update();
    scheduler.advance(30_000);
    await status.release();
    scheduler.advance(60_000);
    await flushAsyncWork();

    expect(
      getCapturedSlackApiCalls("assistant.threads.setStatus").map(
        (call) => call.params["status"],
      ),
    ).toEqual([SLACK_ASSISTANT_ACTIVE_STATUS, SLACK_ASSISTANT_ACTIVE_STATUS]);
  });
});
