import type { BotConfig } from "@/chat/config";
import { findGatewayModel } from "@/chat/pi/gateway-models";
import type { EngineContext } from "@/core/engine-context";
import { readAutomationModelId } from "@/threads/automation-run";

export async function readTurnModelId(
  { executor }: Pick<EngineContext, "executor">,
  bot: Pick<BotConfig, "modelId">,
  threadId: string,
): Promise<string> {
  const chosen = await readAutomationModelId({ sql: executor }, threadId);
  return chosen && findGatewayModel(chosen) ? chosen : bot.modelId;
}
