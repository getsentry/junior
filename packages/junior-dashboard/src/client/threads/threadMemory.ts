import { useQuery } from "@tanstack/react-query";
import * as z from "zod";

import { revalidatedJsonQuery } from "../revalidation";
import { threadSideReadQueryKey } from "./threadSideReads";
import type { ShowTranscriptRow } from "./transcriptBottomPinning";
import { markTranscriptRow } from "./useMessageLinkJump";

const threadMemoryListSchema = z
  .object({
    events: z.array(
      z
        .object({
          memoryIds: z.array(z.string().min(1)).min(1),
          seq: z.number().int().min(0),
          source: z.enum(["captured", "recalled"]),
          turnId: z.string().min(1).optional(),
        })
        .strict(),
    ),
    memories: z.array(
      z
        .object({
          content: z.string().min(1),
          id: z.string().min(1),
          visibility: z.enum(["private", "public"]),
        })
        .strict(),
    ),
  })
  .strict();

export type ThreadMemoryList = z.output<typeof threadMemoryListSchema>;
type ThreadMemory = ThreadMemoryList["memories"][number];
type MemorySource = ThreadMemoryList["events"][number]["source"];

export function useThreadMemories(threadId: string) {
  return useQuery({
    queryFn: revalidatedJsonQuery(
      threadMemoryListSchema,
      `/api/memory/conversations/${encodeURIComponent(threadId)}/memories`,
    ),
    queryKey: threadSideReadQueryKey(threadId, "memories"),
    retry: false,
  });
}

export type ThreadMemoryEntry = {
  memory: ThreadMemory;
  seq: number;
  source: MemorySource;
};

export function threadMemoryEntries(
  list: ThreadMemoryList | undefined,
): ThreadMemoryEntry[] {
  if (!list) return [];
  const byId = new Map(list.memories.map((memory) => [memory.id, memory]));
  const seen = new Set<string>();
  const entries: ThreadMemoryEntry[] = [];
  for (const event of list.events) {
    for (const id of event.memoryIds) {
      const key = `${event.source}:${id}`;
      const memory = byId.get(id);
      if (seen.has(key) || !memory) continue;
      seen.add(key);
      entries.push({ memory, seq: event.seq, source: event.source });
    }
  }
  return entries;
}

export function showMemoryRow(
  root: Element | null,
  seq: number,
  showRow: ShowTranscriptRow,
) {
  const transcript = root?.querySelector('[aria-label="Thread transcript"]');
  let row: Element | undefined;
  let rowSeq: number | undefined;
  for (const candidate of transcript?.querySelectorAll(
    "[data-transcript-seq]",
  ) ?? []) {
    const candidateSeq = Number(candidate.getAttribute("data-transcript-seq"));
    if (candidateSeq >= seq) break;
    if (candidateSeq === rowSeq) continue;
    row = candidate;
    rowSeq = candidateSeq;
  }
  if (!row) return;
  showRow(row, { instant: true });
  markTranscriptRow(row);
}

export function isMemoryCaptureEvent(part: {
  name: string;
  namespace: string;
}): boolean {
  return part.namespace === "memory" && part.name === "memories_captured";
}
