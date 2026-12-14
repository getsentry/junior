type SourcePosition = {
  end: { offset?: number | undefined };
  start: { column: number; offset?: number | undefined };
};

/**
 * Read the Markdown source of one table, so a copy pastes as a table in apps
 * such as Notion. A table in a quote or a list loses the prefix of its rows.
 */
export function tableMarkdown(
  source: string,
  position: SourcePosition | undefined,
): string | undefined {
  if (!position) return undefined;
  const { end, start } = position;
  if (start.offset === undefined || end.offset === undefined) return undefined;

  const prefix = new RegExp(`^[ \\t>]{0,${start.column - 1}}`);
  return source
    .slice(start.offset, end.offset)
    .split("\n")
    .map((line, index) => (index === 0 ? line : line.replace(prefix, "")))
    .join("\n");
}
