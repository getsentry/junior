const LIST_ITEM = /^((?:\s*>)*\s*)(?:([-*+])|(\d{1,9})([.)]))(?: (.*))?$/;

export type ListEnter = { kind: "continue"; marker: string } | { kind: "end" };

export function listEnter(
  line: string,
  rendered?: number,
): ListEnter | undefined {
  const match = LIST_ITEM.exec(line);
  if (!match) return undefined;
  const [, indent, bullet, number, delimiter, content] = match;
  if (!content?.trim()) return { kind: "end" };
  const marker = bullet ?? `${(rendered ?? Number(number)) + 1}${delimiter}`;
  return { kind: "continue", marker: `${indent}${marker} ` };
}
