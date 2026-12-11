import type {
  PluginDecider,
  PluginEmbedder,
  PluginModel,
  PluginModelConfig,
  PluginReranker,
} from "@sentry/junior-plugin-api";
import type { BotConfig, ChatConfig } from "@/chat/config";
import {
  completeDecision,
  completeObject,
  embedTexts,
  GEN_AI_PROVIDER_NAME,
  rerankTexts,
} from "@/chat/pi/client";

/** The bot config models that plugin model calls use. */
export type PluginModelIds = Pick<
  BotConfig,
  | "decisionModelId"
  | "embeddingModelId"
  | "fastModelId"
  | "modelId"
  | "rerankingModelId"
>;

/** The config that plugin model calls read: models and the gateway key. */
export type PluginModelSource = Pick<ChatConfig, "aiGateway"> & {
  bot: PluginModelIds;
};

/** Host hook for the priced cost of one plugin model call. */
export type PluginModelCostRecorder = (cost: {
  costUsd: number;
  modelRole: "decision" | "embedding" | "reranking" | "structured";
}) => Promise<void>;

/** Create the host-owned structured model capability exposed to plugins. */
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

/** Create the host-owned embedding capability exposed to prompt hooks. */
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

/** Create the host-owned reranking capability exposed to prompt hooks. */
export function createPluginReranker(
  config: PluginModelSource,
  pluginName: string,
  runtime: { onCost?: PluginModelCostRecorder | undefined } = {},
): PluginReranker {
  return {
    async rerank(input) {
      const result = await rerankTexts({
        gatewayApiKey: config.aiGateway.apiKey,
        documents: input.documents,
        modelId: config.bot.rerankingModelId,
        query: input.query,
        metadata: {
          pluginName,
          pluginModelRole: "reranking",
        },
      });
      if (result.costUsd !== undefined) {
        await runtime.onCost?.({
          costUsd: result.costUsd,
          modelRole: "reranking",
        });
      }
      return result;
    },
  };
}

/** Create the host-owned decision model capability exposed to tool hooks. */
export function createPluginDecider(
  config: PluginModelSource,
  pluginName: string,
  runtime: {
    onCost?: PluginModelCostRecorder;
    signal?: AbortSignal | undefined;
  } = {},
): PluginDecider {
  return {
    async decide<TChoice extends string>(input: {
      criteria: Record<TChoice, string>;
      instructions: string;
      state: string;
    }) {
      const result = await completeDecision({
        gatewayApiKey: config.aiGateway.apiKey,
        modelId: config.bot.decisionModelId,
        state: input.state,
        questions: {
          answer: {
            type: "choice",
            instructions: input.instructions,
            criteria: input.criteria,
          },
        },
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
      const answer = result.answers.answer;
      return {
        choice: answer.choice as TChoice,
        ...(answer.probabilities
          ? {
              probabilities: answer.probabilities as Partial<
                Record<TChoice, number>
              >,
            }
          : undefined),
        ...(result.costUsd !== undefined
          ? { costUsd: result.costUsd }
          : undefined),
      };
    },
  };
}
