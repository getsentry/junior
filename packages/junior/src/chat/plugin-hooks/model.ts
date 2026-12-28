import type {
  PluginDecider,
  PluginEmbedder,
  PluginModel,
  PluginModelConfig,
  PluginReranker,
  PluginRerankQuestion,
} from "@sentry/junior-plugin-api";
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
  modelRole: "decision" | "embedding" | "reranking" | "structured";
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

const DEFAULT_RERANK_QUESTION: PluginRerankQuestion = {
  instructions:
    "The state is a query. Is `candidate` relevant to what the query asks for?",
  criteria: {
    true: "It has information that the query asks for or needs.",
    false: "It only shares words or a broad topic with the query.",
  },
};

export function createPluginReranker(
  config: PluginModelSource,
  pluginName: string,
  runtime: { onCost?: PluginModelCostRecorder | undefined } = {},
): PluginReranker {
  return {
    async rerank({ documents, query, question = DEFAULT_RERANK_QUESTION }) {
      const { answers, costUsd } = await completeDecision({
        gatewayApiKey: config.aiGateway.apiKey,
        modelId: config.bot.decisionModelId,
        state: query,
        questions: Object.fromEntries(
          documents.map((candidate, index) => [
            `candidate_${index}`,
            {
              type: "boolean" as const,
              instructions: { candidate, question: question.instructions },
              criteria: question.criteria,
            },
          ]),
        ),
        promptName: `${pluginName}.rerank`,
        metadata: {
          pluginName,
          pluginModelRole: "reranking",
        },
      });
      if (costUsd !== undefined) {
        await runtime.onCost?.({ costUsd, modelRole: "reranking" });
      }
      return {
        ...(costUsd !== undefined ? { costUsd } : undefined),
        scores: documents.map(
          (_, index) => answers[`candidate_${index}`]!.probability,
        ),
      };
    },
  };
}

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
