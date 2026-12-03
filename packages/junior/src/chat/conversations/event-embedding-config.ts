import type { AppContext } from "@/app/context-types";

/** Return whether event embeddings and meaning search are enabled. */
export function isEventEmbeddingsEnabled(
  app: Pick<AppContext, "config">,
): boolean {
  return eventEmbeddingModelId(app) !== undefined;
}

/** Return the event embedding model, or undefined when embeddings are off. */
export function eventEmbeddingModelId(
  app: Pick<AppContext, "config">,
): string | undefined {
  const config = app.config;
  return config.eventEmbeddings.enabled === true
    ? config.bot.embeddingModelId
    : undefined;
}
