export function schemaColumns(source, table) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.trim() === `"${table}",`);
  if (start === -1) return undefined;
  const column = /^ {4}[A-Za-z0-9]+: [A-Za-z0-9]+\("([a-z0-9_]+)"/;
  const columns = [];
  for (const line of lines.slice(start + 2)) {
    if (line.startsWith("  }")) break;
    const match = column.exec(line);
    if (match) columns.push(match[1]);
  }
  return columns;
}

export function compareFields({ allowed, baseline, fields, fix, where }) {
  if (!fields) return [`${where}: the check cannot find these fields.`];
  const errors = fields
    .filter((field) => !allowed.includes(field))
    .map((field) => `${where}: "${field}" is not in ${baseline}. ${fix}`);
  for (const field of allowed) {
    if (!fields.includes(field)) {
      errors.push(
        `${where}: "${field}" is gone. Remove it from ${baseline}, so the list shrinks.`,
      );
    }
  }
  return errors;
}
