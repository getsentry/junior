export type QuickOpenMatch = {
  indices: number[];
  score: number;
};

const TIER = 1_000;
const WORD_START_BONUS = 10;
const SPAN_PENALTY = 20;
const TYPO_SCORE = 600;
const TYPO_MIN_LENGTH = 4;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const UPPER = /\p{Lu}/u;
const LOWER = /\p{Ll}/u;

export function quickOpenMatch(
  label: string,
  query: string,
): QuickOpenMatch | undefined {
  const haystack = foldCase(label);
  const starts = wordStarts(label);
  const terms = foldCase(query).split(/\s+/).filter(Boolean);
  const indices = new Set<number>();
  let score = 0;
  for (const term of terms) {
    const match = matchTerm(haystack, starts, term);
    if (!match) return undefined;
    score += match.score;
    for (const index of match.indices) indices.add(index);
  }
  return { indices: [...indices].sort((a, b) => a - b), score };
}

function matchTerm(
  haystack: string,
  starts: Set<number>,
  term: string,
): QuickOpenMatch | undefined {
  let substringAt = -1;
  for (
    let at = haystack.indexOf(term);
    at !== -1;
    at = haystack.indexOf(term, at + 1)
  ) {
    if (starts.has(at)) {
      return { indices: range(at, term.length), score: 3 * TIER - at };
    }
    if (substringAt === -1) substringAt = at;
  }
  if (substringAt !== -1) {
    return {
      indices: range(substringAt, term.length),
      score: 2 * TIER - substringAt,
    };
  }
  const scatter = matchScatter(haystack, starts, term);
  if (scatter && scatter.score >= TYPO_SCORE) return scatter;
  const typo = matchTypo(haystack, starts, term);
  if (!scatter || !typo) return scatter ?? typo;
  return scatter.score >= typo.score ? scatter : typo;
}

function matchScatter(
  haystack: string,
  starts: Set<number>,
  term: string,
): QuickOpenMatch | undefined {
  const indices: number[] = [];
  let wordStarts = 0;
  let from = 0;
  for (const char of term) {
    const at = haystack.indexOf(char, from);
    if (at === -1) return undefined;
    if (starts.has(at)) wordStarts += 1;
    indices.push(...range(at, char.length));
    from = at + char.length;
  }
  const span = indices.at(-1)! - indices[0]!;
  const score = TIER - span * SPAN_PENALTY + wordStarts * WORD_START_BONUS;
  return { indices, score: Math.min(Math.max(score, 1), TIER - 1) };
}

function matchTypo(
  haystack: string,
  starts: Set<number>,
  term: string,
): QuickOpenMatch | undefined {
  if (term.length < TYPO_MIN_LENGTH) return undefined;
  const allowed = term.length < 6 ? 1 : 2;
  let best: { at: number; length: number; distance: number } | undefined;
  for (const at of starts) {
    if (!WORD_CHAR.test(haystack[at]!)) continue;
    const distances = prefixDistances(
      term,
      haystack.slice(at, at + term.length + allowed),
    );
    for (let offset = 0; offset <= 2 * allowed; offset++) {
      const length =
        term.length + (offset % 2 ? -1 : 1) * Math.ceil(offset / 2);
      const distance = distances[length];
      if (distance === undefined) continue;
      if (distance <= allowed && (!best || distance < best.distance)) {
        best = { at, length, distance };
      }
    }
  }
  if (!best) return undefined;
  return {
    indices: range(best.at, best.length),
    score: Math.max(TYPO_SCORE / best.distance - best.at, 1),
  };
}

function prefixDistances(a: string, b: string): number[] {
  let before = Array.from({ length: b.length + 1 }, () => 0);
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  let current = Array.from({ length: b.length + 1 }, () => 0);
  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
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
    [before, previous, current] = [previous, current, before];
  }
  return previous;
}

function foldCase(text: string): string {
  let folded = "";
  for (const char of text) {
    folded += char.toLowerCase().slice(0, char.length);
  }
  return folded;
}

function wordStarts(label: string): Set<number> {
  const starts = new Set([0]);
  for (let at = 1; at < label.length; at++) {
    const char = label[at]!;
    const before = label[at - 1]!;
    if (!WORD_CHAR.test(before) || (UPPER.test(char) && LOWER.test(before))) {
      starts.add(at);
    }
  }
  return starts;
}

function range(start: number, length: number): number[] {
  return Array.from({ length }, (_, offset) => start + offset);
}
