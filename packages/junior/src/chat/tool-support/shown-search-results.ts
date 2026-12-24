import * as z from "zod";
import {
  isToolResultMessage,
  normalizeToolNameFromResult,
} from "@/chat/pi/transcript";
import { SEARCH_TOOLS_NAME } from "@/chat/tool-support/catalog-search";
import { stableSerialize } from "@/chat/tool-support/idempotency";
import type { PiMessage } from "@/core/model/pi-messages";

const shownResultsSchema = z.object({
  results: z.array(z.record(z.string(), z.unknown())),
});

function shownResults(text: string): Array<Record<string, unknown>> {
  try {
    return shownResultsSchema.parse(JSON.parse(text)).results;
  } catch {
    return [];
  }
}

function resultKey(result: Record<string, unknown>): string {
  const { source: _source, ...entry } = result;
  return stableSerialize(JSON.parse(JSON.stringify(entry)));
}

export function shownSearchResults(
  history: readonly PiMessage[],
): (result: Record<string, unknown>) => boolean {
  const shown = new Set(
    history
      .filter(isToolResultMessage)
      .filter(
        (message) => normalizeToolNameFromResult(message) === SEARCH_TOOLS_NAME,
      )
      .flatMap(({ content }) => content)
      .flatMap((part) => (part.type === "text" ? shownResults(part.text) : []))
      .map(resultKey),
  );
  return (result) => shown.has(resultKey(result));
}
