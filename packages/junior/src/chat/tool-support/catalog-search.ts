import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import {
  bm25InverseDocumentFrequency,
  bm25NormalizedFrequency,
  bm25Saturation,
} from "@/search/bm25";
import { effectiveToolExposure } from "@/chat/tool-exposure";
import { summarizeInputSchema } from "@/chat/tool-support/schema-summary";

export const SEARCH_TOOLS_NAME = "searchTools";

const MODEL_VISIBLE_DESCRIPTION_CAP = 180;
// Identity, descriptive guidance, and source/parameter context respectively.
const SEARCH_FIELD_WEIGHTS = [8, 4, 1] as const;
// Drop matches that score below this share of the best match, so a query
// returns the tools that fit it instead of every tool that shares one word.
const MIN_RELATIVE_SCORE = 0.3;
// Length normalization per field. Long tool descriptions add usage guidance,
// not more topics, so they get a weaker length penalty than the other fields.
const BM25_B = [0.75, 0.3, 0.75] as const;

// A synonym match counts for less than an exact match, so a tool that uses
// the query's own word still ranks first.
const SYNONYM_WEIGHT = 0.6;

// The word match is clear when the best tool's name has the query's action
// and object, and the next tool scores below this share of the best. Else
// the model reranks the top candidates.
const CLEAR_LEAD_RATIO = 0.7;
const RERANK_CANDIDATE_COUNT = 20;

// A full action and object match on the tool name doubles the score. Names
// say what a tool does more reliably than its description words do.
const NAME_MATCH_BOOST = 1;

// Common action words that tools and queries use for the same action. These
// are generic English, so they also apply to MCP and plugin tools.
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

// Query words that also match another action, in one direction only. A
// search tool can also list, but a list tool cannot search by text.
const ONE_WAY_SYNONYMS: Record<string, string[]> = {
  list: ["search"],
};

// Short forms in queries that mean exactly the same as their long form. Only
// the query is expanded: most tools have a `repo` parameter, so expanding
// tool text would make "repository" match almost every tool.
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
  name: string;
  fields: [string[], string[], string[]];
  // From the tool name: `commentOnIssue` and `create_issue` have the action
  // "comment" or "create" and the object "issue".
  action: string | undefined;
  objects: string[];
}

// Fold plurals, "-ed", "-ing", and a final "e", so "issues" matches
// "issue", "closed" matches "close", and "updating" matches "update". Both
// the query and the tool text use the same fold, so an odd stem such as
// "clos" still matches itself.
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

// Split a camelCase, snake_case, or kebab-case tool name into its action
// word and object words. Plugin tools use the name without the source
// prefix, so `github_createIssue` gives "create" and "issue".
function nameParts(name: string): Pick<SearchDocument, "action" | "objects"> {
  const words = (name.match(/[\p{L}\p{N}]+/gu) ?? [])
    .flatMap(camelCaseWords)
    .filter((word) => !SEARCH_STOP_WORDS.has(word))
    .map(stem);
  return { action: words[0], objects: words.slice(1) };
}

// Runs after stemming, so the long form is stemmed here to match tool text.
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

// One query word with the weight that each matching tool word gets: 1 for
// the word itself and SYNONYM_WEIGHT for each synonym.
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

/** Summarize catalog descriptions before rendering them into model-visible data. */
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

/**
 * Build the model-visible entry of one catalog tool, as `searchTools` and
 * `loadSkill` return it. Without `schema`, the entry has a `params` preview.
 */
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

/**
 * Collect parameter names and descriptions for search text. Raw schema JSON
 * would add words such as "type", "string", and "properties" to every tool.
 */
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

// A sentence that names another tool, such as "For issues, use
// github_commentOnIssue", tells the model about that other tool. Its words
// would make this tool match queries for the other tool, so ranking skips it.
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

function searchableToolFields(
  name: string,
  definition: AnyToolDefinition,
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
    // The source description is the same for every tool in the source, so
    // it only adds noise to ranking. Source filtering uses the source id.
    terms(
      [definition.source?.id, ...parameterText(definition.inputSchema)]
        .filter(Boolean)
        .join(" "),
    ),
  ];
}

function prepareSearchDocuments(
  tools: Record<string, AnyToolDefinition>,
  source: string | null,
): SearchDocument[] {
  const toolNames = new Set(Object.keys(tools));
  return Object.entries(tools)
    .filter(
      ([, definition]) =>
        effectiveToolExposure(definition) !== "direct" &&
        (source ? definition.source?.id === source : true),
    )
    .map(([name, definition]) => ({
      name,
      fields: searchableToolFields(name, definition, toolNames),
      ...nameParts(definition.identity?.name ?? name),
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

// A query word and its synonyms share one document frequency: the count of
// tools that contain any of the words. A rare synonym then cannot outscore a
// common exact word.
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

// Each word gets its own BM25 saturation before its weight applies. Field
// weights make most matches saturate, so a weight applied to term frequency
// would make a synonym match score the same as an exact match.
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

// Share of the tool's name that the query matches: the action weight (1, or
// SYNONYM_WEIGHT for a synonym) times the share of object words that other
// query words match. Zero unless the query has both the action and an object.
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

// True when one query word is the action of some tool and another is the
// object of some tool. If no single tool has both, such as "create
// repository" with createIssue and getRepository, every match is a guess.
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

export interface CatalogSearch {
  /** Tools that fit the query, best first. */
  matches: string[];
  /**
   * A wider word-match list, best first, when the word match cannot tell
   * which tool fits. Empty when one tool clearly wins or nothing matched.
   */
  unclearCandidates: string[];
  /** The tool whose name is the whole query. It is the first match. */
  exactToolName?: string;
}

/**
 * Rank the deferred catalog tools that match the query by word match. Says
 * when the word match cannot tell which tool fits, so the model reranks. A
 * query that is a tool's exact name puts that tool first, with no rerank.
 */
export function searchCatalogTools(
  tools: Record<string, AnyToolDefinition>,
  query: string,
  source: string | null,
): CatalogSearch {
  const documents = prepareSearchDocuments(tools, source);
  const searchTerms = queryTerms(query);
  if (searchTerms.length === 0) {
    return { matches: [], unclearCandidates: [] };
  }
  const scoredTerms = scoreQueryTerms(searchTerms, documents);
  const averageLengths = averageFieldLengths(documents);
  const ranked = documents
    .map((document) => {
      const score = scoreSearchDocument(document, scoredTerms, averageLengths);
      const match = nameMatch(document, searchTerms);
      return {
        name: document.name,
        nameMatch: match,
        score: score * (1 + NAME_MATCH_BOOST * match),
      };
    })
    .filter(({ score }) => score > 0)
    .sort(
      (left, right) =>
        right.score - left.score || left.name.localeCompare(right.name),
    );
  const noFit =
    !ranked.some(({ nameMatch }) => nameMatch > 0) &&
    namesActionAndObject(documents, searchTerms);
  const minScore = (ranked[0]?.score ?? 0) * MIN_RELATIVE_SCORE;
  const fitting = noFit ? [] : ranked.filter(({ score }) => score >= minScore);
  // The model already knows the tool and wants its schema. Tools with the
  // same source prefix score close to it, so the word match is not clear.
  const exactToolName = documents.find(
    ({ name }) => name === query.trim(),
  )?.name;
  if (exactToolName) {
    return {
      matches: [
        exactToolName,
        ...fitting
          .map(({ name }) => name)
          .filter((name) => name !== exactToolName),
      ],
      unclearCandidates: [],
      exactToolName,
    };
  }
  const [best, next] = ranked;
  const clear =
    !noFit &&
    best !== undefined &&
    best.nameMatch > 0 &&
    (next === undefined || next.score < CLEAR_LEAD_RATIO * best.score);
  return {
    matches: fitting.map(({ name }) => name),
    unclearCandidates: clear
      ? []
      : ranked.slice(0, RERANK_CANDIDATE_COUNT).map(({ name }) => name),
  };
}

/**
 * Tell the model that a `params` preview is not enough to call a tool. Both
 * the searchTools description and the Code Mode hint use it.
 */
export const PARAMS_PREVIEW_HINT =
  "A result with only params is a preview: search its exact name to get its input_schema before you call it.";
