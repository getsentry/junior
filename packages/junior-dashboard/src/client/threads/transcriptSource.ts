import type { TranscriptViewMessage } from "../types";

export type SourceProvider = "github" | "slack";

export function pluginSource(
  plugin: string | undefined,
): SourceProvider | undefined {
  return plugin === "github" ? "github" : undefined;
}

export function transcriptMessageSource(
  message: Pick<TranscriptViewMessage, "postedTo" | "role" | "source">,
): SourceProvider | undefined {
  if (message.postedTo) return pluginSource(message.postedTo);
  if (message.role !== "user" && message.role !== "assistant") return undefined;
  return message.source === "slack" ? "slack" : undefined;
}

export function eventMessageSource(
  message: Pick<TranscriptViewMessage, "eventNamespace">,
): SourceProvider | undefined {
  return pluginSource(message.eventNamespace);
}
