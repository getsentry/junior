import { describe, expect, it } from "vitest";
import { Message } from "chat";
import {
  createTestMessage,
  createTestSlackThread,
  FakeSlackAdapter,
} from "../../fixtures/slack-harness";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("slack harness fixture", () => {
  it("identifies its fake adapter as Slack", () => {
    expect(new FakeSlackAdapter().name).toBe("slack");
  });

  it("ignores the environment bot token when no bot user is requested", () => {
    const previousToken = process.env["SLACK_BOT_TOKEN"];
    process.env["SLACK_BOT_TOKEN"] = "xoxb-environment-token";

    try {
      const adapter = new FakeSlackAdapter();

      expect(() => adapter.webClient).toThrow("No bot token available");
    } finally {
      if (previousToken === undefined) {
        delete process.env["SLACK_BOT_TOKEN"];
      } else {
        process.env["SLACK_BOT_TOKEN"] = previousToken;
      }
    }
  });

  it("creates a Chat SDK message with typed Slack data", () => {
    const dateSent = new Date("2026-08-11T12:00:00.000Z");
    const message = createTestMessage({
      id: "message-1",
      slackThreadId: "slack:C0TEST:1700000000.000",
      text: "hello",
      dateSent,
      raw: {
        channel: "C0TEST",
        ts: "1700000000.100",
        thread_ts: "1700000000.000",
      },
    });

    expect(message).toBeInstanceOf(Message);
    expect(message.toJSON()).toMatchObject({
      _type: "chat:Message",
      id: "message-1",
      metadata: { dateSent: dateSent.toISOString(), edited: false },
      raw: {
        channel: "C0TEST",
        ts: "1700000000.100",
        thread_ts: "1700000000.000",
      },
      text: "hello",
      threadId: "slack:C0TEST:1700000000.000",
    });
  });

  it("uses explicit channelId when provided", async () => {
    const slackThread = await createTestSlackThread(testApp(), {
      id: "thread-3",
      channelId: "C-3",
    });

    expect(slackThread.adapter.name).toBe("slack");
    expect(slackThread.channelId).toBe("C-3");
    expect(slackThread.channel.id).toBe("C-3");
  });

  it("falls back to parsing channelId from slack thread id", async () => {
    const slackThread = await createTestSlackThread(testApp(), {
      id: "slack:C0TEST:1700000000.000",
    });

    expect(slackThread.channelId).toBe("slack:C0TEST");
    expect(slackThread.channel.id).toBe("slack:C0TEST");
  });

  it("keeps posts and postKinds aligned when deleting a duplicate post", async () => {
    const slackThread = await createTestSlackThread(testApp(), {
      id: "slack:C0TEST:1700000000.000",
    });

    await slackThread.post(
      (async function* () {
        yield "same";
      })(),
    );
    const sent = await slackThread.post("same");

    await sent.delete();

    expect(slackThread.posts).toEqual(["same"]);
    expect(slackThread.postKinds).toEqual(["stream"]);
  });

  it("keeps a sent message and recorded post aligned after an edit", async () => {
    const slackThread = await createTestSlackThread(testApp(), {
      id: "slack:C0TEST:1700000000.000",
    });
    const sent = await slackThread.post("before");

    const edited = await sent.edit("after");

    expect(edited).toBe(sent);
    expect(sent.text).toBe("after");
    expect(slackThread.posts).toEqual(["after"]);
    expect(slackThread.postKinds).toEqual(["value"]);
  });

  it("does not inherit leftover adapter scratch when reusing a thread id", async () => {
    const slackThreadId = "slack:C0HARNESS:1700000000.000";
    const first = await createTestSlackThread(testApp(), {
      id: slackThreadId,
      state: {},
    });
    await expect(first.getState()).resolves.toMatchObject({});

    const second = await createTestSlackThread(testApp(), {
      id: slackThreadId,
    });
    await expect(second.getState()).resolves.toEqual({});
  });

  it("preserves adapter channel config when another thread joins the same channel", async () => {
    const channelId = "C0SHARED";
    const first = await createTestSlackThread(testApp(), {
      id: "slack:C0SHARED:1700000000.000",
      channelId,
    });
    await first.channel.setState({
      configuration: {
        entries: {
          "github.repo": {
            key: "github.repo",
            value: "getsentry/junior",
          },
        },
      },
    });

    const second = await createTestSlackThread(testApp(), {
      id: "slack:C0SHARED:1700000001.000",
      channelId,
    });
    await expect(second.channel.state).resolves.toMatchObject({
      configuration: {
        entries: {
          "github.repo": {
            key: "github.repo",
            value: "getsentry/junior",
          },
        },
      },
    });
  });
});
