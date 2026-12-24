import { isDeepStrictEqual } from "node:util";
import * as z from "zod";
import {
  isToolResultMessage,
  normalizeToolNameFromResult,
} from "@/chat/pi/transcript";
import { SEARCH_TOOLS_NAME } from "@/chat/tool-runtime/catalog-search";
import type { PiMessage } from "@/core/model/pi-messages";

const shownResultSchema = z.record(z.string(), z.unknown());
const shownResultsSchema = z.object({ results: z.array(shownResultSchema) });

function shownResults(text: string): Array<Record<string, unknown>> {
  try {
    return shownResultsSchema.parse(JSON.parse(text)).results;
  } catch {
    return [];
  }
}

function withoutSource({ source: _source, ...entry }: Record<string, unknown>) {
  return entry;
}

export function isShownInContext(
  history: readonly PiMessage[],
  id: string,
  versions: Array<Record<string, unknown>>,
): boolean {
  const quotedId = JSON.stringify(id);
  const wanted = versions.map((version) =>
    withoutSource(shownResultSchema.parse(JSON.parse(JSON.stringify(version)))),
  );
  return history.some(
    (message) =>
      isToolResultMessage(message) &&
      normalizeToolNameFromResult(message) === SEARCH_TOOLS_NAME &&
      message.content.some(
        (part) =>
          part.type === "text" &&
          part.text.includes(quotedId) &&
          shownResults(part.text).some((shown) =>
            wanted.some((version) =>
              isDeepStrictEqual(withoutSource(shown), version),
            ),
          ),
      ),
  );
}
