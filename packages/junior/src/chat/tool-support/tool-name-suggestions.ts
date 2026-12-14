import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

const MAX_SUGGESTIONS = 3;
const MAX_SOURCE_TOOLS = 10;

export type ToolNameHint =
  | { suggestions: string[] }
  | { source: string; tools: string[] };

export class ToolNameMissError extends ToolInputError {
  readonly hint: ToolNameHint;

  constructor(message: string, hint: ToolNameHint) {
    super(message);
    this.name = "ToolNameMissError";
    this.hint = hint;
  }
}

export function suggestionCount(hint: ToolNameHint): number {
  return "suggestions" in hint ? hint.suggestions.length : 0;
}

function normalize(name: string): string {
  return name.toLowerCase().replace(/[._-]/g, "");
}

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(Boolean);
}

function hasWordsInOrder(candidate: string[], wanted: string[]): boolean {
  let next = 0;
  for (const word of candidate) {
    if (next < wanted.length && word.startsWith(wanted[next]!)) {
      next += 1;
    }
  }
  return next === wanted.length;
}

function sourceHint(
  source: string,
  remainder: string,
  tools: string[],
): ToolNameHint {
  const wanted = normalize(remainder);
  const id = normalize(source);
  const forms = (tool: string) => {
    const full = normalize(tool);
    return full.startsWith(id) ? [full, full.slice(id.length)] : [full];
  };
  const exact = tools.filter((tool) => forms(tool).includes(wanted));
  if (exact.length > 0) {
    return { suggestions: exact.slice(0, MAX_SUGGESTIONS) };
  }
  const wantedWords = words(remainder);
  const byWords = tools
    .map((tool) => ({ tool, words: words(tool) }))
    .filter(
      (candidate) =>
        wantedWords.length > 0 && hasWordsInOrder(candidate.words, wantedWords),
    )
    .sort((left, right) => left.words.length - right.words.length)
    .map(({ tool }) => tool);
  if (byWords.length > 0) {
    return { suggestions: byWords.slice(0, MAX_SUGGESTIONS) };
  }
  const allowed = editBudget(wanted);
  const byEdits = tools
    .map((tool) => ({
      tool,
      distance: Math.min(
        ...forms(tool).map((form) => editDistance(wanted, form)),
      ),
    }))
    .filter(({ distance }) => distance <= allowed)
    .sort((left, right) => left.distance - right.distance)
    .map(({ tool }) => tool);
  if (byEdits.length > 0) {
    return { suggestions: byEdits.slice(0, MAX_SUGGESTIONS) };
  }
  return { source, tools };
}

function nameForms(name: string, sourceIds: readonly string[]): string[] {
  const base = normalize(name);
  return [
    base,
    ...sourceIds
      .filter((id) => base.length > id.length && base.startsWith(id))
      .map((id) => base.slice(id.length)),
  ];
}

function editBudget(name: string): number {
  return Math.max(1, Math.floor(name.length / 3));
}

function editDistance(a: string, b: string): number {
  let before: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        current[j] = Math.min(current[j]!, before[j - 2]! + 1);
      }
    }
    [before, previous] = [previous, current];
  }
  return previous[b.length]!;
}

export function findToolNameHint(
  name: string,
  tools: Record<string, AnyToolDefinition>,
): ToolNameHint {
  const separator = name.search(/[._]/);
  if (separator > 0) {
    const prefix = normalize(name.slice(0, separator));
    const scoped = Object.keys(tools)
      .filter((tool) => normalize(tools[tool]!.source?.id ?? "") === prefix)
      .sort();
    if (scoped.length > 0) {
      return sourceHint(
        tools[scoped[0]!]!.source!.id,
        name.slice(separator + 1),
        scoped,
      );
    }
  }

  const sourceIds = [
    ...new Set(
      Object.values(tools).flatMap((tool) =>
        tool.source ? [normalize(tool.source.id)] : [],
      ),
    ),
  ].filter((id) => id.length > 0);
  const [wanted, ...wantedWithoutSource] = nameForms(name, sourceIds);
  if (!wanted) {
    return { suggestions: [] };
  }

  const allowed = editBudget(wanted);
  const ranked = Object.keys(tools).flatMap((candidate) => {
    const [full, ...withoutSource] = nameForms(candidate, sourceIds);
    const exact =
      wantedWithoutSource.includes(full!) || withoutSource.includes(wanted);
    const distance = exact ? 0 : editDistance(wanted, full!);
    return distance <= allowed ? [{ candidate, distance }] : [];
  });

  return {
    suggestions: ranked
      .sort(
        (left, right) =>
          left.distance - right.distance ||
          (left.candidate < right.candidate ? -1 : 1),
      )
      .slice(0, MAX_SUGGESTIONS)
      .map(({ candidate }) => candidate),
  };
}

export function renderToolNameHint(hint: ToolNameHint, prefix = ""): string {
  if ("source" in hint) {
    const shown = hint.tools
      .slice(0, MAX_SOURCE_TOOLS)
      .map((tool) => `${prefix}${tool}`);
    const more = hint.tools.length - shown.length;
    const rest = more > 0 ? `, and ${more} more` : "";
    return `Tools in \`${hint.source}\`: ${shown.join(", ")}${rest}.`;
  }
  if (hint.suggestions.length === 0) {
    return "";
  }
  const quoted = hint.suggestions.map((name) => `\`${prefix}${name}\``);
  const last = quoted.pop()!;
  const list =
    quoted.length === 0
      ? last
      : `${quoted.join(", ")}${quoted.length > 1 ? "," : ""} or ${last}`;
  return `Did you mean ${list}?`;
}
