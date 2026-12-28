import type { BaseContext } from "@/base-context";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import { automationModelIdSchema } from "./model-ids";

export function readAutomationModels(app: Pick<BaseContext, "config">) {
  const defaultModelId = app.config.bot.modelId;
  return {
    defaultModelId,
    models: [
      ...new Set([defaultModelId, ...automationModelIdSchema.options]),
    ].map((id) => {
      const { name, cost } = resolveGatewayModel(id);
      return {
        id,
        name,
        inputUsdPerMillionTokens: cost.input,
        outputUsdPerMillionTokens: cost.output,
      };
    }),
  };
}
