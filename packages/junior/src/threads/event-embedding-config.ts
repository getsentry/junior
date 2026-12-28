import type { BaseContext } from "@/base-context";

export function isEventEmbeddingsEnabled(
  app: Pick<BaseContext, "config">,
): boolean {
  return eventEmbeddingModelId(app) !== undefined;
}

export function eventEmbeddingModelId(
  app: Pick<BaseContext, "config">,
): string | undefined {
  const config = app.config;
  return config.eventEmbeddings.enabled === true
    ? config.bot.embeddingModelId
    : undefined;
}
