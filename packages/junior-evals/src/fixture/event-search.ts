import type { AppContext } from "@/app/context";
import * as z from "zod";
import {
  DEFAULT_EVENT_SEARCH_LIMIT,
  searchThreadEventText,
} from "@/threads/event-search";
import { KNOWN_THREAD_EVENT_TYPES, type ThreadEvent } from "@/threads/history";

const searchInputSchema = z.object({
  after_seq: z.number().int().nullish(),
  before_seq: z.number().int().nullish(),
  limit: z.number().int().nullish(),
  query: z.string().nullish(),
  types: z.array(z.enum(KNOWN_THREAD_EVENT_TYPES)).nullish(),
});

export async function keywordSearchEvents(
  app: AppContext,
  conversationId: string,
  input: unknown,
): Promise<ThreadEvent[]> {
  const search = searchInputSchema.parse(input ?? {});
  if (!search.query) return [];
  const latestTurn = await app.stores.events.query(conversationId, {
    limit: 1,
    types: ["turn_started"],
  });
  const turnSeq = latestTurn.events[0]?.seq;
  const beforeSeq =
    turnSeq === undefined
      ? (search.before_seq ?? undefined)
      : Math.min(turnSeq, search.before_seq ?? turnSeq);
  const matches = await searchThreadEventText(app.sql.db(), {
    conversationId,
    limit: search.limit ?? DEFAULT_EVENT_SEARCH_LIMIT,
    query: search.query,
    ...(search.after_seq == null ? undefined : { afterSeq: search.after_seq }),
    ...(beforeSeq === undefined ? undefined : { beforeSeq }),
    ...(search.types ? { types: search.types } : undefined),
  });
  return matches.map((match) => match.event);
}
