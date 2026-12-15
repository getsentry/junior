import type { ThreadRow } from "./inboxData";

export type RowPlaces = ReadonlyMap<string, { index: number; time: string }>;

export function rowPlaces(rows: readonly ThreadRow[]): RowPlaces {
  return new Map(
    rows.map((row, index) => [row.threadId, { index, time: row.time }]),
  );
}

export function heldRows(
  rows: readonly ThreadRow[],
  held: RowPlaces | undefined,
): readonly ThreadRow[] {
  if (!held) return rows;
  const place = (row: ThreadRow) => held.get(row.threadId);
  const seen = rows
    .flatMap((row) => {
      const at = place(row);
      return at ? [{ at, row: { ...row, time: at.time } }] : [];
    })
    .sort((left, right) => left.at.index - right.at.index);
  let next = 0;
  return rows.map((row) => (place(row) ? seen[next++]!.row : row));
}
