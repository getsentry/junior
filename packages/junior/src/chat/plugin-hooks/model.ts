import type {
  PluginDecider,
  PluginEmbedder,
  PluginModel,
  PluginModelConfig,
} from "@sentry/junior-plugin-api";
import type { Experimental_DecisionQuestion } from "ai";
import type { BotConfig, ChatConfig } from "@/chat/config";
import {
  completeDecision,
  completeObject,
  embedTexts,
  GEN_AI_PROVIDER_NAME,
} from "@/chat/pi/client";

export type PluginModelIds = Pick<
  BotConfig,
  "decisionModelId" | "embeddingModelId" | "fastModelId" | "modelId"
>;

export type PluginModelSource = Pick<ChatConfig, "aiGateway"> & {
  bot: PluginModelIds;
};

export type PluginModelCostRecorder = (cost: {
  costUsd: number;
  modelRole: "decision" | "embedding" | "structured";
}) => Promise<void>;

export function createPluginModel(
  config: PluginModelSource,
  pluginName: string,
  options: PluginModelConfig = {},
  runtime: {
    onCost?: PluginModelCostRecorder | undefined;
    signal?: AbortSignal | undefined;
  } = {},
): PluginModel {
  return {
    async completeObject(input) {
      const modelId =
        options.structuredModelId ??
        (options.structuredModel === "default"
          ? config.bot.modelId
          : config.bot.fastModelId);
      const result = await completeObject({
        gatewayApiKey: config.aiGateway.apiKey,
        modelId,
        schema: input.schema,
        prompt: input.prompt,
        ...(input.system !== undefined ? { system: input.system } : undefined),
        ...(input.maxTokens !== undefined
          ? { maxTokens: input.maxTokens }
          : undefined),
        signal: runtime.signal,
        promptName: `${pluginName}.structured_completion`,
        metadata: {
          pluginName,
          pluginModelRole: "structured",
        },
      });
      if (result.costUsd !== undefined) {
        await runtime.onCost?.({
          costUsd: result.costUsd,
          modelRole: "structured",
        });
      }
      return {
        object: result.object,
        ...(result.costUsd !== undefined
          ? { costUsd: result.costUsd }
          : undefined),
      };
    },
  };
}

export function createPluginEmbedder(
  config: PluginModelSource,
  pluginName: string,
  runtime: {
    onCost?: PluginModelCostRecorder | undefined;
    signal?: AbortSignal | undefined;
  } = {},
): PluginEmbedder {
  return {
    model: config.bot.embeddingModelId,
    provider: GEN_AI_PROVIDER_NAME,
    async embedTexts(input) {
      const result = await embedTexts({
        gatewayApiKey: config.aiGateway.apiKey,
        modelId: config.bot.embeddingModelId,
        texts: input.texts,
        ...(input.inputType !== undefined
          ? { inputType: input.inputType }
          : undefined),
        signal: runtime.signal,
        metadata: {
          pluginName,
          pluginModelRole: "embedding",
        },
      });
      if (result.costUsd !== undefined) {
        await runtime.onCost?.({
          costUsd: result.costUsd,
          modelRole: "embedding",
        });
      }
      return result;
    },
  };
}

export function createPluginDecider(
  config: PluginModelSource,
  pluginName: string,
  runtime: {
    onCost?: PluginModelCostRecorder | undefined;
    signal?: AbortSignal | undefined;
  } = {},
): PluginDecider {
  const decide = async <
    const TQuestions extends Record<string, Experimental_DecisionQuestion>,
  >(
    state: string,
    questions: TQuestions,
  ) => {
    const result = await completeDecision({
      gatewayApiKey: config.aiGateway.apiKey,
      modelId: config.bot.decisionModelId,
      state,
      questions,
      signal: runtime.signal,
      promptName: `${pluginName}.decision`,
      metadata: {
        pluginName,
        pluginModelRole: "decision",
      },
    });
    if (result.costUsd !== undefined) {
      await runtime.onCost?.({
        costUsd: result.costUsd,
        modelRole: "decision",
      });
    }
    return result;
  };
  return {
    async decide<TChoice extends string>(input: {
      criteria: Record<TChoice, string>;
      instructions: string;
      state: string;
    }) {
      const { answers, costUsd } = await decide(input.state, {
        answer: {
          type: "choice",
          instructions: input.instructions,
          criteria: input.criteria,
        },
      });
      const { choice, probabilities } = answers.answer;
      return {
        choice: choice as TChoice,
        ...(probabilities
          ? {
              probabilities: probabilities as Partial<Record<TChoice, number>>,
            }
          : undefined),
        ...(costUsd !== undefined ? { costUsd } : undefined),
      };
    },
    async decideEach({ candidates, criteria, instructions, state }) {
      const { answers, costUsd } = await decide(
        state,
        Object.fromEntries(
          candidates.map((candidate, index) => [
            `candidate_${index}`,
            {
              type: "boolean" as const,
              instructions: { candidate, question: instructions },
              criteria,
            },
          ]),
        ),
      );
      return {
        probabilities: candidates.map(
          (_, index) => answers[`candidate_${index}`]!.probability,
        ),
        ...(costUsd !== undefined ? { costUsd } : undefined),
      };
    },
  };
}
