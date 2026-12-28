import type { AutomationModels } from "@sentry/junior/api/schema";

export const mockAutomationModels: AutomationModels = {
  defaultModelId: "anthropic/claude-opus-5.6",
  models: [
    {
      id: "anthropic/claude-opus-5.6",
      name: "Claude Opus 5.6",
      inputUsdPerMillionTokens: 4,
      outputUsdPerMillionTokens: 20,
    },
    {
      id: "anthropic/claude-sonnet-5.5",
      name: "Claude Sonnet 5.5",
      inputUsdPerMillionTokens: 2,
      outputUsdPerMillionTokens: 10,
    },
    {
      id: "anthropic/claude-haiku-5.5",
      name: "Claude Haiku 5.5",
      inputUsdPerMillionTokens: 0.1,
      outputUsdPerMillionTokens: 0.5,
    },
  ],
};
