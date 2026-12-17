import type { AppContext } from "@/app/context-types";

export function isEventEmbeddingsEnabled(
  app: Pick<AppContext, "config">,
): boolean {
  return eventEmbeddingModelId(app) !== undefined;
}

export function eventEmbeddingModelId(
  app: Pick<AppContext, "config">,
): string | undefined {
  const config = app.config;
  return config.eventEmbeddings.enabled === true
    ? config.bot.embeddingModelId
    : undefined;
}
