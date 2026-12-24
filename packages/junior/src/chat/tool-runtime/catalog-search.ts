import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import {
  bm25InverseDocumentFrequency,
  bm25NormalizedFrequency,
  bm25Saturation,
} from "@/search/bm25";
import type { CapabilityEntry } from "@/chat/tool-runtime/capability-pool";
import { summarizeInputSchema } from "@/chat/tool-support/schema-summary";

export const SEARCH_TOOLS_NAME = "searchTools";

const MODEL_VISIBLE_DESCRIPTION_CAP = 180;
const SEARCH_FIELD_WEIGHTS = [8, 4, 1] as const;
const MIN_RELATIVE_SCORE = 0.3;
const BM25_B = [0.75, 0.3, 0.75] as const;

const SYNONYM_WEIGHT = 0.6;

const NAME_MATCH_BOOST = 1;

const CLEAR_LEAD_RATIO = 0.7;

const SEARCH_SYNONYM_GROUPS = [
  ["get", "fetch", "read", "view", "show", "retrieve", "look"],
  ["update", "edit", "change", "modify", "set", "rename"],
  ["create", "add", "new", "make", "write"],
  ["delete", "remove", "archive", "forget", "drop", "discard"],
  ["search", "find", "query", "lookup", "look"],
  ["list", "show", "all", "enumerate"],
  ["comment", "reply", "respond"],
  ["stop", "cancel", "unwatch", "unsubscribe"],
  ["watch", "subscribe", "monitor", "follow"],
  ["save", "store", "remember", "memorize"],
];

const ONE_WAY_SYNONYMS: Record<string, string[]> = {
  list: ["search"],
};

const SEARCH_ABBREVIATIONS: Record<string, string[]> = {
  pr: ["pull", "request"],
  repo: ["repository"],
  msg: ["message"],
};

const SEARCH_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "do",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "please",
  "that",
  "the",
  "this",
  "to",
  "use",
  "we",
  "what",
  "when",
  "where",
  "which",
  "with",
  "you",
  "your",
]);

interface SearchDocument {
  entry: CapabilityEntry;
  fields: [string[], string[], string[]];
  action: string | undefined;
  objects: string[];
}

function stem(term: string): string {
  if (term.length <= 3) {
    return term;
  }
  let stemmed = term;
  if (stemmed.endsWith("ies")) {
    stemmed = `${stemmed.slice(0, -3)}y`;
  } else if (/(?:ss|us|ch|sh|x|z)es$/.test(stemmed)) {
    stemmed = stemmed.slice(0, -2);
  } else if (/[^sui]s$/.test(stemmed)) {
    stemmed = stemmed.slice(0, -1);
  }
  const verbSuffix = /(?:ed|ing)$/.exec(stemmed);
  if (verbSuffix && stemmed.length - verbSuffix[0].length >= 3) {
    stemmed = stemmed.slice(0, -verbSuffix[0].length);
  }
  if (stemmed.length > 3 && stemmed.endsWith("e")) {
    stemmed = stemmed.slice(0, -1);
  }
  return stemmed;
}

function camelCaseWords(chunk: string): string[] {
  return chunk
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/\s+/);
}

function rawTerms(value: string): string[] {
  const chunks = value.match(/[\p{L}\p{N}]+/gu) ?? [];
  const result: string[] = [];
  for (const chunk of chunks) {
    result.push(chunk.toLowerCase());
    const expanded = camelCaseWords(chunk);
    if (expanded.length > 1) {
      result.push(...expanded);
    }
  }
  return result;
}

function nameParts(name: string): Pick<SearchDocument, "action" | "objects"> {
  const words = (name.match(/[\p{L}\p{N}]+/gu) ?? [])
    .flatMap(camelCaseWords)
    .filter((word) => !SEARCH_STOP_WORDS.has(word))
    .map(stem);
  return { action: words[0], objects: words.slice(1) };
}

function expandAbbreviation(term: string): string[] {
  return SEARCH_ABBREVIATIONS[term]?.map(stem) ?? [term];
}

function terms(value: string): string[] {
  return rawTerms(value).map(stem);
}

const synonymsByTerm = new Map<string, Set<string>>();
for (const group of SEARCH_SYNONYM_GROUPS) {
  const stems = group.map(stem);
  for (const term of stems) {
    const synonyms = synonymsByTerm.get(term) ?? new Set<string>();
    for (const synonym of stems) {
      if (synonym !== term) {
        synonyms.add(synonym);
      }
    }
    synonymsByTerm.set(term, synonyms);
  }
}

type QueryTerm = Map<string, number>;

function queryTerms(query: string): QueryTerm[] {
  const unique = [
    ...new Set(
      rawTerms(query)
        .filter((term) => term.length >= 2 && !SEARCH_STOP_WORDS.has(term))
        .map(stem)
        .flatMap(expandAbbreviation),
    ),
  ];
  return unique.map((term) => {
    const weights: QueryTerm = new Map();
    for (const synonym of [
      ...(synonymsByTerm.get(term) ?? []),
      ...(ONE_WAY_SYNONYMS[term] ?? []),
    ]) {
      weights.set(synonym, SYNONYM_WEIGHT);
    }
    weights.set(term, 1);
    return weights;
  });
}

export function summarizeModelVisibleDescription(description: string): string {
  const paragraph =
    description
      .split(/\n\s*\n/)
      .map((part) => part.trim())
      .find(Boolean) ?? "";
  const normalized = paragraph.replace(/\s+/g, " ").trim();
  if (normalized.length <= MODEL_VISIBLE_DESCRIPTION_CAP) {
    return normalized;
  }
  return `${normalized.slice(0, MODEL_VISIBLE_DESCRIPTION_CAP - 3).trimEnd()}...`;
}

function callNotes(definition: AnyToolDefinition): string[] {
  return [
    ...(definition.promptSnippet?.trim()
      ? [definition.promptSnippet.trim()]
      : []),
    ...(definition.promptGuidelines
      ?.map((guideline) => guideline.trim())
      .filter(Boolean) ?? []),
  ];
}

export function catalogToolEntry(
  name: string,
  definition: AnyToolDefinition,
  include: { source: boolean; schema: boolean },
) {
  const notes = callNotes(definition);
  return {
    tool_name: name,
    description: summarizeModelVisibleDescription(definition.description),
    ...(include.source && definition.source
      ? { source: definition.source.id }
      : undefined),
    ...(include.schema
      ? { input_schema: definition.inputSchema }
      : { params: summarizeInputSchema(definition.inputSchema) }),
    ...(notes.length > 0 ? { call_notes: notes } : undefined),
  };
}

export function parameterText(schema: unknown): string[] {
  if (Array.isArray(schema)) {
    return schema.flatMap(parameterText);
  }
  if (!schema || typeof schema !== "object") {
    return [];
  }
  const record = schema as Record<string, unknown>;
  const text: string[] = [];
  if (typeof record["description"] === "string") {
    text.push(record["description"]);
  }
  const properties = record["properties"];
  if (properties && typeof properties === "object") {
    for (const [name, property] of Object.entries(properties)) {
      text.push(name, ...parameterText(property));
    }
  }
  for (const key of ["items", "anyOf", "oneOf", "allOf"]) {
    text.push(...parameterText(record[key]));
  }
  return text;
}

function withoutToolReferences(
  text: string,
  name: string,
  toolNames: Set<string>,
): string {
  return text
    .split(/(?<=[.!?])\s+/)
    .filter(
      (sentence) =>
        !(sentence.match(/[\w-]+/g) ?? []).some(
          (word) => word !== name && toolNames.has(word),
        ),
    )
    .join(" ");
}

function searchableFields(
  { name, definition }: CapabilityEntry,
  toolNames: Set<string>,
): SearchDocument["fields"] {
  return [
    terms(
      [
        name,
        definition.identity?.id,
        definition.identity?.name,
        definition.identity?.plugin,
      ]
        .filter(Boolean)
        .join(" "),
    ),
    terms(
      withoutToolReferences(
        [
          definition.description,
          definition.promptSnippet,
          ...(definition.promptGuidelines ?? []),
        ]
          .filter(Boolean)
          .join(" "),
        name,
        toolNames,
      ),
    ),
    terms(
      [definition.source?.id, ...parameterText(definition.inputSchema)]
        .filter(Boolean)
        .join(" "),
    ),
  ];
}

export function listCapabilities(
  entries: CapabilityEntry[],
  source: string | null,
): CapabilityEntry[] {
  return entries
    .filter(
      ({ definition, kind, plugin }) =>
        !source || [definition.source?.id, plugin, kind].includes(source),
    )
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
    );
}

function prepareSearchDocuments(
  entries: CapabilityEntry[],
  source: string | null,
): SearchDocument[] {
  const toolNames = new Set(
    entries.filter(({ kind }) => kind === "tool").map(({ name }) => name),
  );
  return listCapabilities(entries, source).map((entry) => ({
    entry,
    fields: searchableFields(entry, toolNames),
    ...nameParts(entry.definition.identity?.name ?? entry.name),
  }));
}

function averageFieldLengths(documents: SearchDocument[]): number[] {
  if (documents.length === 0) {
    return SEARCH_FIELD_WEIGHTS.map(() => 0);
  }
  return SEARCH_FIELD_WEIGHTS.map(
    (_, fieldIndex) =>
      documents.reduce(
        (total, document) => total + document.fields[fieldIndex]!.length,
        0,
      ) / documents.length,
  );
}

interface ScoredQueryTerm {
  weights: QueryTerm;
  inverseDocumentFrequency: number;
}

function scoreQueryTerms(
  query: QueryTerm[],
  documents: SearchDocument[],
): ScoredQueryTerm[] {
  const documentTerms = documents.map(
    (document) => new Set(document.fields.flat()),
  );
  return query.map((weights) => {
    const documentFrequency = documentTerms.filter((terms) =>
      [...weights.keys()].some((term) => terms.has(term)),
    ).length;
    return {
      weights,
      inverseDocumentFrequency: bm25InverseDocumentFrequency(
        documents.length,
        documentFrequency,
      ),
    };
  });
}

function weightedTermFrequency(
  document: SearchDocument,
  term: string,
  averageLengths: number[],
): number {
  return document.fields.reduce((weighted, field, fieldIndex) => {
    const termFrequency = field.filter(
      (candidate) => candidate === term,
    ).length;
    if (termFrequency === 0) {
      return weighted;
    }
    return (
      weighted +
      SEARCH_FIELD_WEIGHTS[fieldIndex]! *
        bm25NormalizedFrequency(
          termFrequency,
          field.length,
          averageLengths[fieldIndex] ?? 0,
          BM25_B[fieldIndex]!,
        )
    );
  }, 0);
}

function scoreSearchDocument(
  document: SearchDocument,
  query: ScoredQueryTerm[],
  averageLengths: number[],
): number {
  return query.reduce((score, { weights, inverseDocumentFrequency }) => {
    let best = 0;
    for (const [term, weight] of weights) {
      const frequency = weightedTermFrequency(document, term, averageLengths);
      best = Math.max(best, weight * bm25Saturation(frequency));
    }
    return score + inverseDocumentFrequency * best;
  }, 0);
}

function nameMatch(document: SearchDocument, query: QueryTerm[]): number {
  const { action, objects } = document;
  if (!action || objects.length === 0) {
    return 0;
  }
  let best = 0;
  for (const [actionIndex, term] of query.entries()) {
    const actionWeight = term.get(action) ?? 0;
    if (actionWeight === 0) {
      continue;
    }
    const covered = objects.filter((object) =>
      query.some((other, index) => index !== actionIndex && other.has(object)),
    ).length;
    best = Math.max(best, (actionWeight * covered) / objects.length);
  }
  return best;
}

function namesActionAndObject(
  documents: SearchDocument[],
  query: QueryTerm[],
): boolean {
  const actionTerms = query.flatMap((term, index) =>
    documents.some(({ action }) => action && term.has(action)) ? [index] : [],
  );
  return query.some(
    (term, index) =>
      documents.some(({ objects }) =>
        objects.some((object) => term.has(object)),
      ) && actionTerms.some((actionIndex) => actionIndex !== index),
  );
}

export interface CapabilitySearch {
  matches: string[];
  ranked: string[];
  clearLead?: string;
  exactMatch?: string;
}

export function searchCapabilities(
  entries: CapabilityEntry[],
  query: string,
  source: string | null,
): CapabilitySearch {
  const documents = prepareSearchDocuments(entries, source);
  const searchTerms = queryTerms(query);
  if (searchTerms.length === 0) {
    return { matches: [], ranked: [] };
  }
  const scoredTerms = scoreQueryTerms(searchTerms, documents);
  const averageLengths = averageFieldLengths(documents);
  const ranked = documents
    .map((document) => {
      const score = scoreSearchDocument(document, scoredTerms, averageLengths);
      const match = nameMatch(document, searchTerms);
      return {
        entry: document.entry,
        nameMatch: match,
        score: score * (1 + NAME_MATCH_BOOST * match),
      };
    })
    .filter(({ score }) => score > 0)
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.entry.name.localeCompare(right.entry.name),
    );
  const noFit =
    !ranked.some(({ nameMatch }) => nameMatch > 0) &&
    namesActionAndObject(documents, searchTerms);
  const minScore = (ranked[0]?.score ?? 0) * MIN_RELATIVE_SCORE;
  const fitting = noFit ? [] : ranked.filter(({ score }) => score >= minScore);
  const matches = fitting.map(({ entry }) => entry.id);
  const rankedIds = ranked.map(({ entry }) => entry.id);
  const exactMatch = documents.find(
    ({ entry }) =>
      entry.id === query.trim() ||
      (entry.kind === "tool" && entry.name === query.trim()),
  )?.entry.id;
  if (!exactMatch) {
    const [best, next] = ranked;
    const clear =
      best !== undefined &&
      best.nameMatch > 0 &&
      (next === undefined || next.score < CLEAR_LEAD_RATIO * best.score);
    return {
      matches,
      ranked: rankedIds,
      ...(clear ? { clearLead: best.entry.id } : undefined),
    };
  }
  const exactFirst = (ids: string[]) => [
    exactMatch,
    ...ids.filter((id) => id !== exactMatch),
  ];
  return {
    matches: exactFirst(matches),
    ranked: exactFirst(rankedIds),
    exactMatch,
  };
}

export const PARAMS_PREVIEW_HINT =
  "A result with only params is a preview: search its exact name to get its input_schema before you call it.";
