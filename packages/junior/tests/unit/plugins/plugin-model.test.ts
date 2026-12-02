import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import {
  createPluginDecider,
  createPluginEmbedder,
  createPluginModel,
} from "@/chat/plugins/model";
import { modelCalls, setModelRules } from "../../fixtures/ai-emulator";
import { installGateway } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { mockEmbeddings } from "../../fixtures/retrieval-models";

const testApp = useAppContext({
  options: {
    bot: {
      decisionModelId: "typesafe-ai/jev",
      embeddingModelId: "openai/text-embedding-3-small",
      fastModelId: "openai/gpt-5.4-mini",
      modelId: "openai/gpt-5.5",
    },
  },
});

const schema = z.object({ ok: z.boolean() });

describe("createPluginModel", () => {
  beforeEach(async () => {
    await installGateway();
    await setModelRules([{ reply: [{ type: "text", text: '{"ok":true}' }] }]);
  });

  it("uses the fast model for structured plugin calls by default", async () => {
    const onCost = vi.fn(async () => undefined);

    const result = await createPluginModel(
      testApp().config.bot,
      "test-plugin",
      {},
      { onCost },
    ).completeObject({ prompt: "classify", schema });

    expect((await modelCalls()).map((call) => call.model)).toEqual([
      "openai/gpt-5.4-mini",
    ]);
    expect(result).toEqual({
      costUsd: expect.any(Number),
      object: { ok: true },
    });
    expect(onCost).toHaveBeenCalledWith({
      costUsd: result.costUsd,
      modelRole: "structured",
    });
  });

  it("uses the host default model when requested", async () => {
    await createPluginModel(testApp().config.bot, "test-plugin", {
      structuredModel: "default",
    }).completeObject({ prompt: "extract", schema });

    expect((await modelCalls()).map((call) => call.model)).toEqual([
      "openai/gpt-5.5",
    ]);
  });

  it("passes host cancellation to plugin embedding calls", async () => {
    const embeddings = mockEmbeddings(() => [1]);
    const controller = new AbortController();
    controller.abort();

    await expect(
      createPluginEmbedder(testApp().config.bot, "test-plugin", {
        signal: controller.signal,
      }).embedTexts({ texts: ["remember this"] }),
    ).rejects.toThrow("AI provider error");
    expect(embeddings).toEqual([]);
  });

  it("asks the decision model one choice question", async () => {
    const onCost = vi.fn(async () => undefined);

    const result = await createPluginDecider(
      testApp().config.bot,
      "test-plugin",
      { onCost },
    ).decide({
      criteria: { allow: "Safe change.", block: "Risky change." },
      instructions: "Judge the eval change.",
      state: "+ expect(reply).toBe('done')",
    });

    expect((await modelCalls()).map((call) => call.model)).toEqual([
      "typesafe-ai/jev",
    ]);
    expect(["allow", "block"]).toContain(result.choice);
    expect(Object.keys(result.probabilities ?? {}).sort()).toEqual([
      "allow",
      "block",
    ]);
    expect(onCost).toHaveBeenCalledWith({
      costUsd: result.costUsd,
      modelRole: "decision",
    });
  });
});
