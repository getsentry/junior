import {
  createLocalSource,
  createWebSource,
  defineJuniorPlugin,
  definePromptContext,
  type Destination,
  type PromptContextContribution,
} from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
import { executeAgentRun } from "@/chat/agent";
import { upsertTurnRecord } from "@/chat/task-execution/turn-cursor";
import { TurnInputCommitLostError } from "@/chat/runtime/turn";
import { recordTurnStart } from "../../fixtures/turn-start";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";
import { committedHistory } from "../../fixtures/agent-runner";
import { mockEmbeddings } from "../../fixtures/retrieval-models";
import { useDatabase } from "../../fixtures/sql";
import { mockTitleModel } from "../../fixtures/title-model";

useDatabase();
// Prompt hooks embed the Turn input for recall.
beforeEach(() => {
  mockEmbeddings(() => [1, 0]);
});

const LOCAL_DESTINATION = {
  platform: "local",
  conversationId: "local:test:plugin-prompt-hooks",
} satisfies Destination;
const LOCAL_SOURCE = createLocalSource(LOCAL_DESTINATION.conversationId);

// The texts that the user prompt hook got, oldest first.
const userPromptTexts: string[] = [];

type ModelMessage = {
  role: string;
  content: string | Array<{ type: string; text?: string }>;
};

/** Answer each model request with "Done." and keep the requests. */
function recordedModel(): Array<{ messages: ModelMessage[] }> {
  const requests: Array<{ messages: ModelMessage[] }> = [];
  mockTitleModel("Done.", {
    onRequest: (request) =>
      requests.push({ messages: (request.messages ?? []) as ModelMessage[] }),
  });
  return requests;
}

/** The text of the last user message of a model request. */
function lastUserText(request: { messages: ModelMessage[] } | undefined) {
  const message = request?.messages
    .filter(({ role }) => role === "user")
    .at(-1);
  if (!message) return "";
  return typeof message.content === "string"
    ? message.content
    : message.content.map((part) => part.text ?? "").join("");
}

describe("plugin prompt hook composition", () => {
  beforeEach(() => {
    userPromptTexts.length = 0;
  });
  const testApp = useAppContext({
    plugins: [
      defineJuniorPlugin({
        manifest: {
          name: "notes",
          displayName: "Memory",
          description: "Memory test plugin",
        },
        hooks: {
          systemPrompt() {
            return [{ text: "System memory guidance." }];
          },
          async userPrompt(ctx) {
            userPromptTexts.push(ctx.text);
            return [
              {
                text: `User memory guidance for ${ctx.text}.`,
              },
            ];
          },
        },
      }),
    ],
  });

  it("renders prompt messages from plugin hooks", async () => {
    const requests = recordedModel();
    await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-plugin-prompt-hooks",
      instruction: {
        text: "hello",
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    });

    expect(JSON.stringify(requests[0]?.messages)).toContain(
      "User memory guidance for hello.",
    );
    expect(lastUserText(requests[0])).toContain(
      "<current-instruction>\nhello\n</current-instruction>",
    );
    expect(lastUserText(requests[0])).not.toContain(
      "User memory guidance for hello.",
    );
  });

  it("persists structured context used by the prompt", async () => {
    const recall = definePromptContext({
      kind: "recall",
      version: 1,
      schema: z.object({
        memories: z.array(z.object({ id: z.string(), content: z.string() })),
      }),
      renderPrompt: ({ memories }) => memories[0]!.content,
    });
    // A plain method that reads `this`, not a definePromptContext closure.
    const note: PromptContextContribution = {
      context: {
        kind: "note",
        version: 1,
        content: { note: "Run the tests." },
      },
      renderPrompt() {
        return String(this.context.content["note"]);
      },
    };
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "notes",
            displayName: "Memory",
            description: "Memory test plugin",
          },
          hooks: {
            userPrompt() {
              return [
                recall({
                  memories: [{ id: "memory-1", content: "Use pnpm." }],
                }),
                note,
              ];
            },
          },
        }),
      ],
    });

    const turnId = "turn-plugin-structured-context";
    const requests = recordedModel();
    await executeAgentRun(app, {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId,
      instruction: { text: "hello" },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    });

    expect(JSON.stringify(requests[0]?.messages)).toContain("Use pnpm.");
    expect(JSON.stringify(requests[0]?.messages)).toContain("Run the tests.");
    const eventStore = app.stores.events;
    const stored = await eventStore.loadByIdempotencyKey(
      LOCAL_DESTINATION.conversationId,
      `turn:${turnId}:context:notes:0`,
    );
    expect(stored?.data).toEqual({
      type: "turn_context",
      turnId,
      pluginName: "notes",
      kind: "recall",
      version: 1,
      content: {
        memories: [{ id: "memory-1", content: "Use pnpm." }],
      },
    });
    const storedMethod = await eventStore.loadByIdempotencyKey(
      LOCAL_DESTINATION.conversationId,
      `turn:${turnId}:context:notes:1`,
    );
    expect(storedMethod?.data).toEqual({
      type: "turn_context",
      turnId,
      pluginName: "notes",
      kind: "note",
      version: 1,
      content: { note: "Run the tests." },
    });
  });

  it("replays checkpointed structured context after input acknowledgement fails", async () => {
    const recall = definePromptContext({
      kind: "recall",
      version: 1,
      schema: z.object({
        memories: z.array(z.object({ id: z.string(), content: z.string() })),
      }),
      renderPrompt: ({ memories }) => memories[0]!.content,
    });
    let recallCount = 0;
    const app = createTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "notes",
            displayName: "Memory",
            description: "Memory test plugin",
          },
          hooks: {
            userPrompt() {
              recallCount += 1;
              return [
                recall({
                  memories: [
                    {
                      id: `memory-${recallCount}`,
                      content: `Use pnpm snapshot ${recallCount}.`,
                    },
                  ],
                }),
              ];
            },
          },
        }),
      ],
    });

    const turnId = "turn-plugin-context-input-redelivery";
    const request = {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId,
      instruction: { text: "hello" },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    };
    await recordTurnStart(app, request.conversationId, turnId);
    const requests = recordedModel();
    await expect(
      executeAgentRun(app, {
        ...request,
        durability: {
          onInputCommitted() {
            throw new TurnInputCommitLostError();
          },
        },
      }),
    ).rejects.toBeInstanceOf(TurnInputCommitLostError);

    await executeAgentRun(app, request);

    expect(recallCount).toBe(1);
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0]?.messages)).toContain(
      "Use pnpm snapshot 1.",
    );
    expect(JSON.stringify(requests[0]?.messages)).not.toContain(
      "Use pnpm snapshot 2.",
    );
    const stored = await app.stores.events.loadByIdempotencyKey(
      LOCAL_DESTINATION.conversationId,
      `turn:${turnId}:context:notes:0`,
    );
    expect(stored?.data).toMatchObject({
      type: "turn_context",
      content: {
        memories: [{ id: "memory-1", content: "Use pnpm snapshot 1." }],
      },
    });
  });

  it("runs user prompt hooks for non-bootstrap follow-up prompts", async () => {
    const firstRequests = recordedModel();
    await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-plugin-prompt-follow-up-1",
      instruction: {
        text: "hello",
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    });
    const firstPromptMessage = {
      role: "user",
      content: [{ type: "text", text: lastUserText(firstRequests[0]) }],
      timestamp: 1,
    };

    const secondRequests = recordedModel();
    await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-plugin-prompt-follow-up-2",
      instruction: {
        text: "again",
      },
      history: committedHistory([
        firstPromptMessage,
        {
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
          stopReason: "stop",
        },
      ] as never),
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    });

    expect(userPromptTexts).toEqual(["hello", "again"]);
    expect(JSON.stringify(secondRequests[0]?.messages)).toContain(
      "User memory guidance for again.",
    );
  });

  it("does not run user prompt hooks for steering messages", async () => {
    const requests = recordedModel();
    let steered = false;
    await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-plugin-prompt-steering",
      instruction: {
        text: "hello",
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
      durability: {
        drainSteeringMessages: async (inject) => {
          if (!steered) {
            steered = true;
            await inject([
              { text: "steer me", provenance: { authority: "instruction" } },
            ]);
          }
          return [];
        },
      },
    });

    expect(userPromptTexts).toEqual(["hello"]);
    expect(lastUserText(requests[1])).not.toContain("User memory guidance");
    expect(lastUserText(requests[1])).toContain(
      "<current-instruction>\nsteer me\n</current-instruction>",
    );
  });

  it("runs user prompt hooks when a resumed record has no prompt checkpoint", async () => {
    await upsertTurnRecord(testApp(), {
      source: createWebSource(LOCAL_DESTINATION.conversationId),
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-plugin-prompt-resume-before-prompt",
      sliceId: 1,
      state: "paused",
      piMessages: [],
      resumeReason: "auth",
      errorMessage: "authorization required",
    });

    const requests = recordedModel();
    await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-plugin-prompt-resume-before-prompt",
      instruction: {
        text: "resume me",
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    });

    expect(userPromptTexts).toEqual(["resume me"]);
    expect(JSON.stringify(requests[0]?.messages)).toContain(
      "User memory guidance for resume me.",
    );
  });

  it("does not run user prompt hooks when a resumed record has a prompt checkpoint", async () => {
    await recordTurnStart(
      testApp(),
      LOCAL_DESTINATION.conversationId,
      "turn-plugin-prompt-resume-after-prompt",
    );
    await upsertTurnRecord(testApp(), {
      source: createWebSource(LOCAL_DESTINATION.conversationId),
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-plugin-prompt-resume-after-prompt",
      sliceId: 1,
      state: "paused",
      piMessages: [
        {
          role: "user",
          content: [{ type: "text", text: "checkpointed prompt" }],
          timestamp: Date.now(),
        },
      ] as never,
      promptSaved: true,
      resumeReason: "timeout",
      errorMessage: "timed out",
    });

    const requests = recordedModel();
    await executeAgentRun(testApp(), {
      conversationId: LOCAL_DESTINATION.conversationId,
      turnId: "turn-plugin-prompt-resume-after-prompt",
      instruction: {
        text: "resume me",
      },
      destination: LOCAL_DESTINATION,
      source: LOCAL_SOURCE,
    });

    // The run continues from the checkpointed prompt and sends no new one.
    expect(userPromptTexts).toEqual([]);
    expect(lastUserText(requests[0])).toBe("checkpointed prompt");
    expect(JSON.stringify(requests[0]?.messages)).not.toContain(
      "User memory guidance",
    );
  });
});
