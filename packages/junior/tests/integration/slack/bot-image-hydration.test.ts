import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFreshAppContext,
  useAppContext,
} from "../../fixtures/app-context";
import {
  createTestMessage,
  createTestSlackThread,
  createTestDestination,
} from "../../fixtures/slack-harness";
import { createModelAgentRunnerForRun } from "../../fixtures/agent-runner";
import { createModelStream } from "../../fixtures/model-stream";
import {
  hydrateConversationMessages,
  persistConversationMessages,
} from "@/conversations/messages";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { resetTestEnv } from "../../fixtures/stub-env";

const testApp = useAppContext();

const listSlackThreadRepliesMock = vi.fn();
// Inline vision summaries are the fallback when a profile model cannot read
// images.
const TEXT_ONLY_MODEL_ID = "alibaba/qwen3.7-max";
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

async function createRuntime(
  args: Parameters<
    typeof import("../../fixtures/chat-runtime").createTestChatRuntime
  >[1],
  env: NodeJS.ProcessEnv = {},
) {
  resetTestEnv({
    AI_VISION_MODEL: "",
    SLACK_BOT_TOKEN: "xoxb-test-token",
    SLACK_BOT_USER_TOKEN: "",
    ...env,
  });
  vi.resetModules();
  const app = await createFreshAppContext();
  const { createTestChatRuntime } = await import("../../fixtures/chat-runtime");
  return { app, ...createTestChatRuntime(app, args) };
}

function createReplyAgentRunner() {
  return createModelAgentRunnerForRun(testApp(), () =>
    createModelStream([{ type: "text", text: "ok" }]),
  );
}

function extractImageAttachmentSummary(
  promptText: string | undefined,
): string | undefined {
  if (!promptText) {
    return undefined;
  }

  const match = promptText.match(/<summary>\n([\s\S]*)\n<\/summary>/);
  return match?.[1];
}

describe("bot image hydration", () => {
  beforeEach(() => {
    listSlackThreadRepliesMock.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("hydrates thread image backfill once across agent instances with shared state", async () => {
    listSlackThreadRepliesMock.mockResolvedValue([
      {
        ts: "1700000000.100",
        files: [],
      },
    ]);

    const { app, slackRuntime } = await createRuntime(
      {
        services: {
          visionContext: {
            listSlackThreadReplies: listSlackThreadRepliesMock,
          },
          agentRunner: createReplyAgentRunner(),
        },
      },
      {
        AI_VISION_MODEL: "openai/gpt-5.4",
      },
    );
    const firstThread = await createTestSlackThread(app, {
      id: "slack:C0IMAGE:1700000000.000",
      state: {
        conversation: {
          schemaVersion: 1,
          messages: [
            {
              id: "1700000000.100",
              role: "user",
              text: "candidate profile image posted earlier",
              createdAtMs: 1700000000100,
              meta: {
                slackTs: "1700000000.100",
              },
              author: {
                userId: "U-user",
                userName: "user",
              },
            },
          ],
          processing: {},
          vision: {
            byFileId: {},
          },
        },
      },
    });

    // The prior visible message lives in SQL now; thread-state only carries the
    // backfill/vision scratch that keeps this run from re-backfilling.
    const seededConversation = coerceThreadConversationState({});
    seededConversation.messages.push({
      id: "1700000000.100",
      role: "user",
      text: "candidate profile image posted earlier",
      createdAtMs: 1700000000100,
      meta: { slackTs: "1700000000.100" },
      author: { userId: "U-user", userName: "user" },
    });
    await persistConversationMessages(app, {
      conversation: seededConversation,
      conversationId: "slack:C0IMAGE:1700000000.000",
    });

    await slackRuntime.handleNewMention(
      firstThread,
      createTestMessage({
        id: "1700000000.200",
        text: "/brief on this candidate",
        slackThreadId: "slack:C0IMAGE:1700000000.000",
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
      }),
      {
        conversationId: firstThread.id,
        destination: createTestDestination(firstThread),
      },
    );

    const persisted = await firstThread.getState();
    const secondThread = await createTestSlackThread(app, {
      id: "slack:C0IMAGE:1700000000.000",
      state: persisted,
    });

    await slackRuntime.handleNewMention(
      secondThread,
      createTestMessage({
        id: "1700000000.300",
        text: "follow up without new images",
        slackThreadId: "slack:C0IMAGE:1700000000.000",
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
      }),
      {
        conversationId: secondThread.id,
        destination: createTestDestination(secondThread),
      },
    );

    expect(listSlackThreadRepliesMock).toHaveBeenCalledTimes(1);
  }, 20_000);

  it("rebuilds summaries after the separate cache expires", async () => {
    listSlackThreadRepliesMock.mockResolvedValue([
      {
        ts: "1700000008.100",
        files: [
          {
            id: "F_EXPIRED",
            mimetype: "image/png",
            url_private_download: "https://files.slack.com/private/expired.png",
          },
        ],
      },
    ]);
    const downloadFileMock = vi.fn(async () => Buffer.from("downloaded-image"));
    const completeTextMock = vi.fn(async () => ({
      text: "Rebuilt screenshot summary",
      message: {} as never,
    }));
    const { app, slackRuntime } = await createRuntime(
      {
        services: {
          visionContext: {
            listSlackThreadReplies: listSlackThreadRepliesMock,
            downloadFile: downloadFileMock,
            completeText: completeTextMock,
          },
          agentRunner: createReplyAgentRunner(),
        },
      },
      { AI_VISION_MODEL: "openai/gpt-5.4" },
    );
    const slackThreadId = "slack:C0IMAGE:1700000008.000";
    const seededConversation = coerceThreadConversationState({});
    seededConversation.messages.push({
      id: "1700000008.100",
      role: "user",
      text: "expired screenshot",
      createdAtMs: 1700000008100,
      meta: {
        slackTs: "1700000008.100",
        imageFileIds: ["F_EXPIRED"],
        imagesHydrated: true,
      },
      author: { userId: "U-user", userName: "user" },
    });
    await persistConversationMessages(app, {
      conversation: seededConversation,
      conversationId: slackThreadId,
    });
    const slackThread = await createTestSlackThread(app, { id: slackThreadId });

    await slackRuntime.handleNewMention(
      slackThread,
      createTestMessage({
        id: "1700000008.200",
        text: "what did that screenshot show?",
        slackThreadId,
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
      }),
      {
        conversationId: slackThread.id,
        destination: createTestDestination(slackThread),
      },
    );

    expect(downloadFileMock).toHaveBeenCalledTimes(1);
    expect(completeTextMock).toHaveBeenCalledTimes(1);
    const { loadConversationVisionCache } =
      await import("@/chat/slack/vision-cache");
    expect(
      (await loadConversationVisionCache(app, slackThreadId)).byFileId[
        "F_EXPIRED"
      ],
    ).toEqual(
      expect.objectContaining({ summary: "Rebuilt screenshot summary" }),
    );
  });

  it("does not hydrate thread images when AI_VISION_MODEL is explicitly empty", async () => {
    const { app, slackRuntime } = await createRuntime({
      services: {
        visionContext: {
          listSlackThreadReplies: listSlackThreadRepliesMock,
        },
        agentRunner: createReplyAgentRunner(),
      },
    });
    const slackThread = await createTestSlackThread(app, {
      id: "slack:C0IMAGE:1700000001.000",
      state: {
        conversation: {
          schemaVersion: 1,
          messages: [],
          processing: {},
          vision: {
            byFileId: {},
          },
        },
      },
    });

    await slackRuntime.handleNewMention(
      slackThread,
      createTestMessage({
        id: "1700000001.200",
        text: "",
        slackThreadId: "slack:C0IMAGE:1700000001.000",
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
        attachments: [
          {
            type: "image",
            mimeType: "image/png",
            name: "screen.png",
            data: Buffer.from("fake-image"),
          },
        ],
      }),
      {
        conversationId: slackThread.id,
        destination: createTestDestination(slackThread),
      },
    );

    expect(listSlackThreadRepliesMock).not.toHaveBeenCalled();
    const persistedState = (await slackThread.getState()) as {
      conversation: Record<string, unknown>;
    };
    expect(persistedState.conversation).not.toHaveProperty("vision");
    const conversation = coerceThreadConversationState(
      await slackThread.getState(),
    );
    await hydrateConversationMessages(app, {
      conversation,
      conversationId: slackThread.id,
    });
    const persistedMessage = conversation.messages.find(
      (entry) => entry.meta?.slackTs === "1700000001.200",
    );
    expect(persistedMessage).toMatchObject({
      author: {
        isBot: false,
      },
      text: "[non-text message]",
      meta: {
        attachmentCount: 1,
        imageAttachmentCount: 1,
        imagesHydrated: false,
        slackTs: "1700000001.200",
      },
    });
  }, 20_000);

  it("backfills older image messages after vision is enabled later", async () => {
    const firstRuntime = await createRuntime({
      services: {
        visionContext: {
          listSlackThreadReplies: listSlackThreadRepliesMock,
        },
        agentRunner: createReplyAgentRunner(),
      },
    });
    const firstThread = await createTestSlackThread(firstRuntime.app, {
      id: "slack:C0IMAGE:1700000002.000",
      state: {
        conversation: {
          schemaVersion: 1,
          messages: [],
          processing: {},
          vision: {
            byFileId: {},
          },
        },
      },
    });

    await firstRuntime.slackRuntime.handleNewMention(
      firstThread,
      createTestMessage({
        id: "1700000002.100",
        text: "what is in this screenshot?",
        slackThreadId: "slack:C0IMAGE:1700000002.000",
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
        attachments: [
          {
            type: "image",
            mimeType: "image/png",
            name: "screen.png",
            data: Buffer.from("fake-image"),
          },
        ],
      }),
      {
        conversationId: firstThread.id,
        destination: createTestDestination(firstThread),
      },
    );

    listSlackThreadRepliesMock.mockResolvedValue([
      {
        ts: "1700000002.100",
        files: [
          {
            id: "F_OLD",
            mimetype: "image/png",
            url_private_download: "https://files.slack.com/private/old.png",
          },
        ],
      },
    ]);
    const downloadFileMock = vi.fn(async () => Buffer.from("downloaded-image"));
    const completeTextMock = vi.fn(async () => ({
      text: "Recovered screenshot context",
      message: {} as never,
    }));

    // Capture scratch before createRuntime reloads modules and forks a fresh
    // memory adapter; seed it into the second instance below.
    const firstScratch = await firstThread.getState();
    const secondRuntime = await createRuntime(
      {
        services: {
          visionContext: {
            listSlackThreadReplies: listSlackThreadRepliesMock,
            downloadFile: downloadFileMock,
            completeText: completeTextMock,
          },
          agentRunner: createReplyAgentRunner(),
        },
      },
      {
        AI_VISION_MODEL: "openai/gpt-5.4",
      },
    );
    const secondThread = await createTestSlackThread(secondRuntime.app, {
      id: "slack:C0IMAGE:1700000002.000",
      state: firstScratch,
    });

    await secondRuntime.slackRuntime.handleNewMention(
      secondThread,
      createTestMessage({
        id: "1700000002.200",
        text: "follow up without new uploads",
        slackThreadId: "slack:C0IMAGE:1700000002.000",
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
      }),
      {
        conversationId: secondThread.id,
        destination: createTestDestination(secondThread),
      },
    );

    expect(listSlackThreadRepliesMock).toHaveBeenCalledTimes(1);
    expect(downloadFileMock).toHaveBeenCalledTimes(1);
    expect(completeTextMock).toHaveBeenCalledTimes(1);
    const persistedState = (await secondThread.getState()) as {
      conversation: Record<string, unknown>;
    };
    const conversation = coerceThreadConversationState(
      await secondThread.getState(),
    );
    await hydrateConversationMessages(secondRuntime.app, {
      conversation,
      conversationId: secondThread.id,
    });
    expect(
      conversation.messages.find((message) => message.id === "1700000002.100")
        ?.meta,
    ).toEqual(
      expect.objectContaining({
        imagesHydrated: true,
        imageFileIds: ["F_OLD"],
      }),
    );
    expect(persistedState.conversation).not.toHaveProperty("vision");
    const { loadConversationVisionCache } =
      await import("@/chat/slack/vision-cache");
    const visionCache = await loadConversationVisionCache(
      secondRuntime.app,
      secondThread.id,
    );
    expect(visionCache.byFileId["F_OLD"]?.summary).toBe(
      "Recovered screenshot context",
    );
    expect(visionCache.backfillCompletedAtMs).toBeTypeOf("number");
  });

  it("reuses the thread image summary instead of re-analyzing the same upload", async () => {
    listSlackThreadRepliesMock.mockResolvedValue([
      {
        ts: "1700000003.100",
        files: [
          {
            id: "F_CUR",
            mimetype: "image/png",
            url_private_download: "https://files.slack.com/private/current.png",
          },
        ],
      },
    ]);
    const downloadFileMock = vi.fn(async () => Buffer.from("downloaded-image"));
    const completeTextMock = vi.fn(async () => ({
      text: "Current screenshot summary",
      message: {} as never,
    }));
    const attachmentFetch = vi.fn(async () => PNG_BYTES);
    const streamForRun = vi.fn((request) => {
      expect(request.instruction.attachments).toEqual([
        expect.objectContaining({
          mediaType: "image/png",
          filename: "screen.png",
          promptText: expect.stringContaining("Current screenshot summary"),
        }),
      ]);
      return createModelStream([{ type: "text", text: "ok" }]);
    });

    const { slackRuntime, app: appContext } = await createRuntime(
      {
        services: {
          visionContext: {
            listSlackThreadReplies: listSlackThreadRepliesMock,
            downloadFile: downloadFileMock,
            completeText: completeTextMock,
          },
          agentRunner: createModelAgentRunnerForRun(testApp(), streamForRun),
        },
      },
      {
        AI_VISION_MODEL: "openai/gpt-5.4",
        AI_MODEL: TEXT_ONLY_MODEL_ID,
      },
    );

    await slackRuntime.handleNewMention(
      await createTestSlackThread(appContext, {
        id: "slack:C0IMAGE:1700000003.000",
        state: {
          conversation: {
            schemaVersion: 1,
            messages: [],
            processing: {},
            vision: {
              byFileId: {},
            },
          },
        },
      }),
      createTestMessage({
        id: "1700000003.100",
        text: "explain this screenshot",
        slackThreadId: "slack:C0IMAGE:1700000003.000",
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
        attachments: [
          {
            type: "image",
            mimeType: "image/png",
            name: "screen.png",
            fetchData: attachmentFetch,
          },
        ],
      }),
      {
        conversationId: "slack:C0IMAGE:1700000003.000",
        destination: createTestDestination(
          await createTestSlackThread(appContext, {
            id: "slack:C0IMAGE:1700000003.000",
            state: {
              conversation: {
                schemaVersion: 1,
                messages: [],
                processing: {},
                vision: {
                  byFileId: {},
                },
              },
            },
          }),
        ),
      },
    );

    expect(downloadFileMock).toHaveBeenCalledTimes(1);
    expect(completeTextMock).toHaveBeenCalledTimes(1);
    expect(attachmentFetch).toHaveBeenCalledTimes(1);
    expect(streamForRun).toHaveBeenCalledTimes(1);
  });

  it("keeps cached image summaries aligned with attachment positions", async () => {
    listSlackThreadRepliesMock.mockResolvedValue([
      {
        ts: "1700000004.100",
        files: [
          {
            id: "F_MISSING",
            mimetype: "image/png",
            url_private_download: "https://files.slack.com/private/missing.png",
          },
          {
            id: "F_CACHED",
            mimetype: "image/png",
            url_private_download: "https://files.slack.com/private/cached.png",
          },
        ],
      },
    ]);
    const downloadFileMock = vi.fn(async () => Buffer.from("downloaded-image"));
    let completeTextCallCount = 0;
    const completeTextMock = vi.fn(async () => {
      completeTextCallCount += 1;
      if (completeTextCallCount === 1) {
        return {
          text: "",
          message: {} as never,
        };
      }
      if (completeTextCallCount === 2) {
        return {
          text: "Second cached summary",
          message: {} as never,
        };
      }
      return {
        text: "First attachment summary",
        message: {} as never,
      };
    });
    const firstAttachmentFetch = vi.fn(async () => PNG_BYTES);
    const secondAttachmentFetch = vi.fn(async () => PNG_BYTES);
    const streamForRun = vi.fn((request) => {
      expect(request.instruction.attachments).toEqual([
        expect.objectContaining({
          filename: "first.png",
          promptText: expect.stringContaining("First attachment summary"),
        }),
        expect.objectContaining({
          filename: "second.png",
          promptText: expect.stringContaining("Second cached summary"),
        }),
      ]);
      return createModelStream([{ type: "text", text: "ok" }]);
    });

    const { slackRuntime, app: appContext } = await createRuntime(
      {
        services: {
          visionContext: {
            listSlackThreadReplies: listSlackThreadRepliesMock,
            downloadFile: downloadFileMock,
            completeText: completeTextMock,
          },
          agentRunner: createModelAgentRunnerForRun(testApp(), streamForRun),
        },
      },
      {
        AI_VISION_MODEL: "openai/gpt-5.4",
        AI_MODEL: TEXT_ONLY_MODEL_ID,
      },
    );

    await slackRuntime.handleNewMention(
      await createTestSlackThread(appContext, {
        id: "slack:C0IMAGE:1700000004.000",
        state: {
          conversation: {
            schemaVersion: 1,
            messages: [],
            processing: {},
            vision: {
              byFileId: {},
            },
          },
        },
      }),
      createTestMessage({
        id: "1700000004.100",
        text: "compare these screenshots",
        slackThreadId: "slack:C0IMAGE:1700000004.000",
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
        attachments: [
          {
            type: "image",
            mimeType: "image/png",
            name: "first.png",
            fetchData: firstAttachmentFetch,
          },
          {
            type: "image",
            mimeType: "image/png",
            name: "second.png",
            fetchData: secondAttachmentFetch,
          },
        ],
      }),
      {
        conversationId: "slack:C0IMAGE:1700000004.000",
        destination: createTestDestination(
          await createTestSlackThread(appContext, {
            id: "slack:C0IMAGE:1700000004.000",
            state: {
              conversation: {
                schemaVersion: 1,
                messages: [],
                processing: {},
                vision: {
                  byFileId: {},
                },
              },
            },
          }),
        ),
      },
    );

    expect(downloadFileMock).toHaveBeenCalledTimes(2);
    expect(completeTextMock).toHaveBeenCalledTimes(3);
    expect(firstAttachmentFetch).toHaveBeenCalledTimes(1);
    expect(secondAttachmentFetch).toHaveBeenCalledTimes(1);
    expect(streamForRun).toHaveBeenCalledTimes(1);
  });

  it("truncates inline image summaries to the cached summary limit", async () => {
    listSlackThreadRepliesMock.mockResolvedValue([]);
    const longSummary = "A".repeat(550);
    const completeTextMock = vi.fn(async () => ({
      text: longSummary,
      message: {} as never,
    }));
    const streamForRun = vi.fn((request) => {
      const promptText = request.instruction.attachments?.[0]?.promptText;
      const summary = extractImageAttachmentSummary(promptText);
      expect(summary).toBe(longSummary.slice(0, 500));
      expect(summary).toHaveLength(500);
      return createModelStream([{ type: "text", text: "ok" }]);
    });

    const { slackRuntime, app: appContext } = await createRuntime(
      {
        services: {
          visionContext: {
            listSlackThreadReplies: listSlackThreadRepliesMock,
            completeText: completeTextMock,
          },
          agentRunner: createModelAgentRunnerForRun(testApp(), streamForRun),
        },
      },
      {
        AI_VISION_MODEL: "openai/gpt-5.4",
        AI_MODEL: TEXT_ONLY_MODEL_ID,
      },
    );

    await slackRuntime.handleNewMention(
      await createTestSlackThread(appContext, {
        id: "slack:C0IMAGE:1700000005.000",
        state: {
          conversation: {
            schemaVersion: 1,
            messages: [],
            processing: {},
            vision: {
              byFileId: {},
            },
          },
        },
      }),
      createTestMessage({
        id: "1700000005.100",
        text: "summarize this screenshot",
        slackThreadId: "slack:C0IMAGE:1700000005.000",
        isMention: true,
        author: {
          userId: "U-user",
          userName: "user",
          fullName: "User Example",
          isBot: false,
          isMe: false,
        },
        attachments: [
          {
            type: "image",
            mimeType: "image/png",
            name: "long.png",
            data: PNG_BYTES,
          },
        ],
      }),
      {
        conversationId: "slack:C0IMAGE:1700000005.000",
        destination: createTestDestination(
          await createTestSlackThread(appContext, {
            id: "slack:C0IMAGE:1700000005.000",
            state: {
              conversation: {
                schemaVersion: 1,
                messages: [],
                processing: {},
                vision: {
                  byFileId: {},
                },
              },
            },
          }),
        ),
      },
    );

    expect(completeTextMock).toHaveBeenCalledTimes(1);
    expect(streamForRun).toHaveBeenCalledTimes(1);
  });
});
