import { isCollapsibleActivityEntry } from "./TranscriptActivityGroup";
import { inboxItemIdFromToolCall } from "../inbox/inboxItemFormat";
import { isMemoryCaptureEvent } from "./threadMemory";
import type { RenderedTranscriptEntry } from "./transcriptRenderModel";
import { entryMatchesSearch } from "./transcriptSearch";
import type { TranscriptUnreadRange } from "./transcriptReadPosition";
import { calendarDay, calendarDaysAgo, formatTime } from "../time";

type SubagentEntry = Extract<RenderedTranscriptEntry, { kind: "subagent" }>;

export type TranscriptListRow =
  | { kind: "unread_marker"; key: string }
  | {
      kind: "entry";
      entry: RenderedTranscriptEntry;
      key: string;
      seq?: number | undefined;
      tasks?: SubagentEntry[];
    }
  | {
      kind: "activity";
      entries: RenderedTranscriptEntry[];
      key: string;
      seq?: number | undefined;
    }
  | {
      kind: "tasks";
      entries: SubagentEntry[];
      key: string;
      seq?: number | undefined;
    };

export const UNREAD_MARKER_KEY = "unread-marker";

export function transcriptListRows(input: {
  entries: readonly RenderedTranscriptEntry[];
  keyPrefix: string;
  knownActivityKeys: Map<string, string>;
  search?: string | undefined;
  unread?: TranscriptUnreadRange | undefined;
}): TranscriptListRow[] {
  const { entries, search } = input;
  const startsTurn = (entry: RenderedTranscriptEntry) =>
    entry.kind === "message" && entry.message.role === "user";
  const matches = (entry: RenderedTranscriptEntry) =>
    search === undefined || entryMatchesSearch(entry, search);
  const claimedActivityKeys = new Set<string>();
  const rows: TranscriptListRow[] = [];
  const markerSeq =
    search === undefined ? unreadMarkerSeq(entries, input.unread) : undefined;
  let markerPending = markerSeq !== undefined;
  const pushRow = (
    row: Exclude<TranscriptListRow, { kind: "unread_marker" }>,
  ) => {
    if (markerPending && row.seq !== undefined && row.seq >= markerSeq!) {
      markerPending = false;
      rows.push({ kind: "unread_marker", key: UNREAD_MARKER_KEY });
    }
    rows.push(row);
  };
  let asks: RenderedTranscriptEntry[] = [];
  const pushAsks = () => {
    for (const ask of asks) {
      if (!matches(ask)) continue;
      if (markerPending && ask.seq !== undefined && ask.seq >= markerSeq!) {
        markerPending = false;
        rows.push({ kind: "unread_marker", key: UNREAD_MARKER_KEY });
      }
      pushRow({
        kind: "entry",
        entry: ask,
        key: `${input.keyPrefix}:${ask.key}`,
        seq: lastRowSeq(rows) ?? ask.seq,
      });
    }
    asks = [];
  };
  let tasks: SubagentEntry[] = [];
  const pushTurnEnd = () => {
    const visible = tasks.filter(matches);
    if (visible.length > 0) {
      const rowSeq = lastRowSeq(rows);
      const taskSeq = lastEntrySeq(tasks);
      const seq =
        rowSeq === undefined || taskSeq === undefined
          ? (rowSeq ?? taskSeq)
          : Math.max(rowSeq, taskSeq);
      const last = rows.at(-1);
      if (last?.kind === "entry" && isReplyEntry(last.entry)) {
        rows.pop();
        pushRow({ ...last, seq, tasks: visible });
      } else {
        pushRow({
          kind: "tasks",
          entries: visible,
          key: `${input.keyPrefix}:tasks:${tasks[0]!.key}`,
          seq,
        });
      }
    }
    tasks = [];
    pushAsks();
  };
  const lastAskKeys = lastAskEntryKeys(entries);
  const moveOut = (entry: RenderedTranscriptEntry): boolean => {
    if (isAskEntry(entry)) {
      if (lastAskKeys.has(entry.key)) asks.push(entry);
      return true;
    }
    if (isTaskEntry(entry)) tasks.push(entry);
    else if (!isCaptureEntry(entry)) return false;
    return true;
  };

  for (let index = 0; index < entries.length;) {
    const entry = entries[index]!;
    if (moveOut(entry)) {
      index += 1;
      continue;
    }
    if (startsTurn(entry)) pushTurnEnd();
    if (isCollapsibleActivityEntry(entry)) {
      const group: RenderedTranscriptEntry[] = [];
      while (index < entries.length) {
        const next = entries[index]!;
        if (!moveOut(next)) {
          if (!isCollapsibleActivityEntry(next)) break;
          if (
            group.length > 0 &&
            startsTurn(next) &&
            (tasks.length > 0 || asks.length > 0)
          ) {
            break;
          }
          group.push(next);
        }
        index += 1;
      }
      const visible = group.filter(matches);
      if (visible.length > 0) {
        pushRow({
          kind: "activity",
          entries: visible,
          key: stableActivityGroupKey({
            claimedKeys: claimedActivityKeys,
            entries: group,
            keyPrefix: input.keyPrefix,
            knownKeys: input.knownActivityKeys,
          }),
          seq: lastEntrySeq(group),
        });
      }
      continue;
    }
    if (matches(entry)) {
      pushRow({
        kind: "entry",
        entry,
        key: `${input.keyPrefix}:${entry.key}`,
        seq: entry.seq,
      });
    }
    index += 1;
  }
  pushTurnEnd();
  return rows;
}

export function liveActivityIndex(
  rows: readonly TranscriptListRow[],
): number | undefined {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === "activity") return index;
    if (row.kind === "entry" && row.entry.kind === "message") return undefined;
  }
  return undefined;
}

function askedItemId(entry: RenderedTranscriptEntry): string | undefined {
  return entry.kind === "tool"
    ? inboxItemIdFromToolCall(entry.part)
    : undefined;
}

function isAskEntry(entry: RenderedTranscriptEntry): boolean {
  return askedItemId(entry) !== undefined;
}

function lastAskEntryKeys(
  entries: readonly RenderedTranscriptEntry[],
): Set<string> {
  const keys = new Map<string, string>();
  for (const entry of entries) {
    const itemId = askedItemId(entry);
    if (itemId !== undefined) keys.set(itemId, entry.key);
  }
  return new Set(keys.values());
}

export function askRowIndex(
  rows: readonly TranscriptListRow[],
  itemId: string,
): number | undefined {
  const index = rows.findIndex(
    (row) => row.kind === "entry" && askedItemId(row.entry) === itemId,
  );
  return index < 0 ? undefined : index;
}

function lastRowSeq(rows: readonly TranscriptListRow[]): number | undefined {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind !== "unread_marker" && row.seq !== undefined) return row.seq;
  }
  return undefined;
}

function isReplyEntry(entry: RenderedTranscriptEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "assistant" &&
    !entry.message.eventType &&
    !entry.message.context
  );
}

function isTaskEntry(entry: RenderedTranscriptEntry): entry is SubagentEntry {
  return entry.kind === "subagent" && entry.part.childKind === "task";
}

function isCaptureEntry(entry: RenderedTranscriptEntry): boolean {
  return entry.kind === "structured_event" && isMemoryCaptureEvent(entry.part);
}

export function rowIndexForSeq(
  rows: readonly TranscriptListRow[],
  seq: number,
): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const row = rows[middle]!;
    const rowSeq =
      row.kind === "unread_marker"
        ? (rowSeqBefore(rows, middle) ?? Number.NEGATIVE_INFINITY)
        : row.seq;
    if (rowSeq !== undefined && rowSeq < seq) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function rowIndexBeforeSeq(
  rows: readonly TranscriptListRow[],
  seq: number,
): number | undefined {
  let index: number | undefined;
  let runSeq: number | undefined;
  for (let i = rowIndexForSeq(rows, seq) - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.kind === "unread_marker") continue;
    if (index !== undefined && row.seq !== runSeq) break;
    index = i;
    runSeq = row.seq;
  }
  return index;
}

function rowSeqBefore(
  rows: readonly TranscriptListRow[],
  index: number,
): number | undefined {
  const row = rows[index - 1];
  return row === undefined || row.kind === "unread_marker"
    ? undefined
    : row.seq;
}

export function transcriptRowSizeClass(row: TranscriptListRow): string {
  if (row.kind !== "entry") return row.kind;
  const { entry } = row;
  return entry.kind === "message"
    ? `message:${entry.message.role}`
    : entry.kind;
}

const COMFORTABLE_ROW_EXTRA_PX = 8;

export function defaultTranscriptRowSize(
  sizeClass: string,
  comfortable = false,
): number {
  return (
    baseTranscriptRowSize(sizeClass) +
    (comfortable ? COMFORTABLE_ROW_EXTRA_PX : 0)
  );
}

function baseTranscriptRowSize(sizeClass: string): number {
  if (sizeClass === "unread_marker") return 32;
  if (sizeClass === "activity") return 36;
  if (sizeClass === "tasks") return 36;
  if (sizeClass === "attachments_delivered") return 240;
  if (sizeClass === "message:assistant") return 120;
  if (sizeClass.startsWith("message:")) return 80;
  return 44;
}

function unreadMarkerSeq(
  entries: readonly RenderedTranscriptEntry[],
  unread: TranscriptUnreadRange | undefined,
): number | undefined {
  if (!unread) return undefined;
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const seq = entries[middle]!.seq;
    if (seq !== undefined && seq <= unread.afterSeq) low = middle + 1;
    else high = middle;
  }
  const seq = entries[low]?.seq;
  return seq !== undefined && seq <= unread.throughSeq ? seq : undefined;
}

function lastEntrySeq(
  entries: readonly RenderedTranscriptEntry[],
): number | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const seq = entries[index]!.seq;
    if (seq !== undefined) return seq;
  }
  return undefined;
}

function stableActivityGroupKey(args: {
  claimedKeys: Set<string>;
  entries: RenderedTranscriptEntry[];
  keyPrefix: string;
  knownKeys: Map<string, string>;
}): string {
  const entryKeys = args.entries.map(
    (entry) => `${args.keyPrefix}:${entry.key}`,
  );
  const knownKey = entryKeys
    .map((entryKey) => args.knownKeys.get(entryKey))
    .find((key) => key !== undefined && !args.claimedKeys.has(key));
  const groupKey =
    knownKey ?? `${args.keyPrefix}:activity:${args.entries[0]!.key}`;

  args.claimedKeys.add(groupKey);
  for (const entryKey of entryKeys) {
    args.knownKeys.set(entryKey, groupKey);
  }
  return groupKey;
}

function entryTimestamp(
  entry: RenderedTranscriptEntry | undefined,
): number | undefined {
  if (!entry) return undefined;
  return entry.kind === "message" ? entry.message.timestamp : entry.timestamp;
}

function rowTimestamp(row: TranscriptListRow): number | undefined {
  if (row.kind === "unread_marker") return undefined;
  if (row.kind === "entry") return entryTimestamp(row.entry);
  return entryTimestamp(row.entries[0]);
}

export function transcriptDayLabels(
  rows: readonly TranscriptListRow[],
  nowMs: number,
  timeZone: string,
): Map<number, string> {
  const labels = new Map<number, string>();
  const nowDay = calendarDay(nowMs, timeZone);
  let lastDay: number | undefined;
  for (const [index, row] of rows.entries()) {
    const time = rowTimestamp(row);
    if (time === undefined) continue;
    const day = calendarDay(time, timeZone);
    if (day === lastDay) continue;
    lastDay = day;
    const days = calendarDaysAgo(time, nowDay, timeZone);
    labels.set(
      index,
      days <= 0
        ? "Today"
        : days === 1
          ? "Yesterday"
          : formatTime(time, {
              day: "numeric",
              month: "short",
              timeZone,
              weekday: "long",
            }),
    );
  }
  return labels;
}
