import { getChatConfig } from "@/chat/config";

/** Return whether event embeddings and meaning search are enabled. */
export function isEventEmbeddingsEnabled(): boolean {
  return eventEmbeddingModelId() !== undefined;
}

/** Return the event embedding model, or undefined when embeddings are off. */
export function eventEmbeddingModelId(): string | undefined {
  const config = getChatConfig();
  return config.eventEmbeddings.enabled === true
    ? config.bot.embeddingModelId
    : undefined;
}
