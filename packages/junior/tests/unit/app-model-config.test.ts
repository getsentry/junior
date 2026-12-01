import { beforeEach, describe, expect, it } from "vitest";
import { defineJuniorPlugins } from "@/app";
import type { BotConfig } from "@/chat/config";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

const testApp = useAppContext({ options: {} });

let originalBotConfig: BotConfig;

beforeEach(() => {
  originalBotConfig = { ...testApp().config.bot };
});

describe("createApp model config", () => {
  it("configures all host model ids from createApp options", async () => {
    const created = await createTestApp({
      embeddingModelId: "openai/text-embedding-3-large",
      fastModelId: "anthropic/claude-haiku-4.5",
      guardianModelId: "openai/gpt-6-luna",
      imageGenerationModelId: "google/gemini-3-pro-image",
      modelId: "anthropic/claude-sonnet-5",
      rerankingModelId: "voyage/rerank-2.5",
      transcriptionModelId: "elevenlabs/scribe-v1",
      visionModelId: "openai/gpt-5.6-sol",
      webSearchModelId: "openai/gpt-5.4",
      plugins: defineJuniorPlugins([]),
    });

    expect(created.context.config.bot).toMatchObject({
      embeddingModelId: "openai/text-embedding-3-large",
      fastModelId: "anthropic/claude-haiku-4.5",
      guardianModelId: "openai/gpt-6-luna",
      imageGenerationModelId: "google/gemini-3-pro-image",
      modelId: "anthropic/claude-sonnet-5",
      rerankingModelId: "voyage/rerank-2.5",
      transcriptionModelId: "elevenlabs/scribe-v1",
      visionModelId: "openai/gpt-5.6-sol",
      webSearchModelId: "openai/gpt-5.4",
    });
  });

  it("restores model config when an override is invalid", async () => {
    await expect(
      createTestApp({
        embeddingModelId: "openai/text-embedding-3-large",
        fastModelId: " ",
        plugins: defineJuniorPlugins([]),
      }),
    ).rejects.toThrow("fastModelId must not be empty");

    expect(testApp().config.bot.embeddingModelId).toBe(
      originalBotConfig.embeddingModelId,
    );
    expect(testApp().config.bot.fastModelId).toBe(
      originalBotConfig.fastModelId,
    );
  });

  it("starts each app from the defaults instead of an earlier app's options", async () => {
    const created = await createTestApp({
      modelId: "openai/gpt-5.6-sol",
      fastModelId: "anthropic/claude-haiku-4.5",
      limits: {
        contextWindowTokens: 2_000,
        eventAutomationRunLimit: { maxRuns: 2, windowMs: 60 * 60 * 1000 },
        maxToolCallsPerTurn: 3,
      },
      slack: {
        completedReactionEmoji: "jr-done",
      },
      plugins: defineJuniorPlugins([]),
    });
    expect(created.context.config.bot).toMatchObject({
      contextWindowTokens: 2_000,
      modelId: "openai/gpt-5.6-sol",
      eventAutomationRunWindowMs: 60 * 60 * 1000,
      maxEventAutomationRuns: 2,
      maxToolCallsPerTurn: 3,
    });

    const next = await createTestApp({ plugins: defineJuniorPlugins([]) });

    expect(next.context.config.bot).toMatchObject({
      contextWindowTokens: originalBotConfig.contextWindowTokens,
      modelId: originalBotConfig.modelId,
      fastModelId: originalBotConfig.fastModelId,
      eventAutomationRunWindowMs: originalBotConfig.eventAutomationRunWindowMs,
      maxEventAutomationRuns: originalBotConfig.maxEventAutomationRuns,
      maxToolCallsPerTurn: originalBotConfig.maxToolCallsPerTurn,
    });
    expect(next.context.config.slack.completedReactionEmoji).toBe(
      "white_check_mark",
    );
  });
});
