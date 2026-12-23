import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createApp, type JuniorAppOptions } from "@/app";
import type { AppContext } from "@/app/context-types";
import { renderScriptTools } from "@/chat/codemode/script-tools";
import {
  createPluginEmbedder,
  createPluginReranker,
} from "@/chat/plugins/model";
import { buildCapabilitySections } from "@/chat/prompt";
import {
  estimateModelTextTokens,
  estimateTextTokens,
} from "@/chat/services/token-estimate";
import { summarizeModelVisibleDescription } from "@/chat/tool-support/catalog-search";
import { findCatalogTools } from "@/chat/tool-support/catalog-search-decision";
import { createSearchToolsTool } from "@/chat/tools/search-tools";
import {
  buildCapabilityPool,
  capabilityEntry,
  createCapabilityRanker,
  type CapabilityEntry,
} from "@/cli/capability-pool";
import { mapBounded } from "@/fan-out";
import { initSentry } from "@/instrumentation";
import { rankSearchMatches } from "@/search/match-ranking";
import * as z from "zod";

interface PoolEntry extends CapabilityEntry {
  hint: string;
}

const caseSetSchema = z.enum([
  "first",
  "follow-up",
  "search-query",
  "trigger",
  "neighbour",
]);

const poolCaseSchema = z
  .object({
    set: caseSetSchema,
    category: z.string().min(1),
    source: z.string().min(1),
    input: z.string().min(1),
    previous: z.string().min(1).optional(),
    expected: z.array(z.string().min(1)).min(1),
  })
  .strict();

const extraToolSchema = z
  .object({
    tool_name: z.string().min(1),
    source: z.string().min(1),
    description: z.string().min(1),
    params: z.string(),
  })
  .strict();

type PoolCase = z.output<typeof poolCaseSchema>;
type ExtraTool = z.output<typeof extraToolSchema>;

type Ranker = (query: string) => Promise<string[]>;

interface CallStats {
  ms: number[];
  costUsd: number[];
  fallbacks: number;
}

function emptyCallStats(): CallStats {
  return { ms: [], costUsd: [], fallbacks: 0 };
}

const CANDIDATE_COUNT = 20;
const RECALL_KS = [1, 3, 5] as const;
const HINT_K = 3;
const evalsRoot = path.resolve(import.meta.dirname, "..");

const VOYAGE_RERANK_URL = "https://api.voyageai.com/v1/rerank";
const VOYAGE_RERANK_MODELS = ["rerank-2.5-lite", "rerank-3"] as const;
type VoyageRerankModel = (typeof VOYAGE_RERANK_MODELS)[number];
const VOYAGE_RERANK_USD_PER_MILLION_TOKENS: Record<VoyageRerankModel, number> =
  {
    "rerank-2.5-lite": 0.02,
    "rerank-3": 0.05,
  };
const voyageRerankResponseSchema = z.object({
  data: z.array(z.object({ index: z.number(), relevance_score: z.number() })),
  usage: z.object({ total_tokens: z.number() }),
});

type ScoreDocuments = (query: string, documents: string[]) => Promise<number[]>;

const { values: args } = parseArgs({
  options: {
    app: { type: "string" },
    plugins: { type: "string" },
    "extra-tools": { type: "string" },
    cases: {
      type: "string",
      default: path.join(evalsRoot, "src/pool-recall-cases.json"),
    },
    sets: { type: "string" },
  },
});

function withHint(entry: CapabilityEntry): PoolEntry {
  return {
    ...entry,
    hint: `- ${entry.id}: ${summarizeModelVisibleDescription(entry.definition.description)}`,
  };
}

function extraToolEntry(tool: ExtraTool): CapabilityEntry {
  return capabilityEntry("tool", tool.tool_name, {
    description: tool.description,
    exposure: "deferred",
    identity: { id: tool.tool_name, name: tool.tool_name, plugin: tool.source },
    source: { id: tool.source, description: tool.source },
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(
        tool.params
          .split(/\s+/)
          .filter(Boolean)
          .map((param) => [param, {}]),
      ),
    },
  });
}

async function buildPool() {
  const pluginsPath =
    args.plugins ?? (args.app ? path.join(args.app, "plugins.ts") : undefined);
  const pluginsUrl = pluginsPath && pathToFileURL(path.resolve(pluginsPath));
  const extraTools = args["extra-tools"]
    ? z
        .array(extraToolSchema)
        .parse(JSON.parse(await readFile(args["extra-tools"], "utf8")))
    : [];
  if (args.app) process.chdir(path.resolve(args.app));
  process.env["SKILL_DIRS"] = [
    path.join(evalsRoot, "fixtures/skills"),
    path.join(evalsRoot, "fixtures/plugins/eval-pantry/skills"),
  ].join(path.delimiter);
  const configured = pluginsUrl
    ? ((await import(pluginsUrl.href)) as {
        plugins: NonNullable<JuniorAppOptions["plugins"]>;
      })
    : undefined;
  const { context: app } = await createApp(
    configured ? { plugins: configured.plugins } : undefined,
  );
  const pool = await buildCapabilityPool(app);
  const builtKeys = new Set(pool.entries.map(({ key }) => key));
  const entries = [
    ...pool.entries,
    ...extraTools
      .filter(({ tool_name }) => !builtKeys.has(tool_name))
      .map(extraToolEntry),
  ].map(withHint);
  const sections = buildCapabilitySections({
    availableSkills: pool.skills,
    activeMcpCatalogs: [],
    scriptTools: renderScriptTools(pool.toolPlan.scriptTools),
    toolGuidance: [],
    workspaces: [],
  });
  const alwaysOn = {
    "available-skills": sections["available-skills"] ?? "",
    "script-tools": sections["script-tools"] ?? "",
    "searchTools description": createSearchToolsTool(
      app,
      pool.toolPlan.catalogTools,
      { owner: "none" },
    ).description,
    "searchMcpTools providers": app.catalog
      .getMcpProviders()
      .map(
        ({ manifest }) =>
          `- ${manifest.name}: ${summarizeModelVisibleDescription(manifest.description)}`,
      )
      .join("\n"),
  };
  return { app, entries, alwaysOn };
}

function bm25Ranker(entries: PoolEntry[]): Ranker {
  const rank = createCapabilityRanker(entries);
  return async (query) => rank(query);
}

function cosine(left: number[], right: number[]): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (const [index, value] of left.entries()) {
    dot += value * right[index]!;
    leftNorm += value * value;
    rightNorm += right[index]! * right[index]!;
  }
  return dot / Math.sqrt(leftNorm * rightNorm);
}

async function embeddingRanker(
  app: AppContext,
  entries: PoolEntry[],
): Promise<Ranker> {
  const embedder = createPluginEmbedder(app.config, "memory");
  const { vectors: documents } = await embedder.embedTexts({
    texts: entries.map((entry) => entry.hint),
    inputType: "document",
  });
  return async (query) => {
    const {
      vectors: [vector],
    } = await embedder.embedTexts({ texts: [query], inputType: "query" });
    return entries
      .map((entry, index) => ({
        id: entry.id,
        score: cosine(vector!, documents[index]!),
      }))
      .sort((left, right) => right.score - left.score)
      .slice(0, CANDIDATE_COUNT)
      .map(({ id }) => id);
  };
}

function fusedRanker(lexical: Ranker, vector: Ranker): Ranker {
  return async (query) => {
    const [lexicalIds, vectorIds] = await Promise.all([
      lexical(query),
      vector(query),
    ]);
    const ids = [...new Set([...lexicalIds, ...vectorIds])];
    return rankSearchMatches(
      ids.map((id) => ({
        item: id,
        ranks: {
          ...(lexicalIds.includes(id)
            ? { lexical: lexicalIds.indexOf(id) + 1 }
            : undefined),
          ...(vectorIds.includes(id)
            ? { vector: vectorIds.indexOf(id) + 1 }
            : undefined),
        },
      })),
      { key: (id) => id },
    );
  };
}

function gatewayVoyageScorer(
  app: AppContext,
  modelId: string,
  stats: CallStats,
): ScoreDocuments {
  const reranker = createPluginReranker(
    { ...app.config, bot: { ...app.config.bot, rerankingModelId: modelId } },
    "memory",
    {
      onCost: async ({ costUsd }) => {
        stats.costUsd.push(costUsd);
      },
    },
  );
  return async (query, documents) =>
    (await reranker.rerank({ query, documents })).scores;
}

function voyageApiScorer(
  apiKey: string,
  model: VoyageRerankModel,
  stats: CallStats,
): ScoreDocuments {
  return async (query, documents) => {
    const response = await fetch(VOYAGE_RERANK_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ query, documents, model }),
    });
    if (!response.ok) {
      throw new Error(
        `Voyage returned ${response.status}: ${await response.text()}`,
      );
    }
    const body = voyageRerankResponseSchema.parse(await response.json());
    stats.costUsd.push(
      (body.usage.total_tokens * VOYAGE_RERANK_USD_PER_MILLION_TOKENS[model]) /
        1_000_000,
    );
    const scores = documents.map(() => Number.NEGATIVE_INFINITY);
    for (const { index, relevance_score } of body.data) {
      scores[index] = relevance_score;
    }
    return scores;
  };
}

function crossEncoderRanker(
  entries: PoolEntry[],
  base: Ranker,
  score: ScoreDocuments,
  stats: CallStats,
): Ranker {
  const hintById = new Map(entries.map(({ id, hint }) => [id, hint]));
  return async (query) => {
    const candidates = (await base(query)).slice(0, CANDIDATE_COUNT);
    if (candidates.length === 0) return [];
    const startedAt = performance.now();
    const scores = await score(
      query,
      candidates.map((id) => hintById.get(id)!),
    );
    stats.ms.push(performance.now() - startedAt);
    return candidates
      .map((id, index) => ({ id, score: scores[index]! }))
      .sort((left, right) => right.score - left.score)
      .map(({ id }) => id);
  };
}

function searchToolsRanker(
  app: AppContext,
  entries: PoolEntry[],
  stats: CallStats,
): Ranker {
  const tools = Object.fromEntries(
    entries.map(({ key, definition }) => [key, definition]),
  );
  const idByKey = new Map(entries.map(({ id, key }) => [key, id]));
  return async (query) => {
    const startedAt = performance.now();
    const { matches, decision } = await findCatalogTools(app, {
      cost: { owner: "none" },
      query,
      source: null,
      tools,
    });
    if (decision) stats.ms.push(performance.now() - startedAt);
    if (decision === "fallback") stats.fallbacks += 1;
    return matches.map((key) => idByKey.get(key)!);
  };
}

function hasGatewayCredential(): boolean {
  return Boolean(
    process.env["AI_GATEWAY_API_KEY"]?.trim() ||
    process.env["VERCEL_OIDC_TOKEN"]?.trim(),
  );
}

async function buildRankers(
  app: AppContext,
  entries: PoolEntry[],
): Promise<{
  rankers: Record<string, Ranker>;
  callStats: Record<string, CallStats>;
}> {
  const bm25 = bm25Ranker(entries);
  const rankers: Record<string, Ranker> = { bm25 };
  const callStats: Record<string, CallStats> = {};
  const addRerank = (
    baseName: string,
    label: string,
    rerank: (stats: CallStats) => Ranker,
  ) => {
    const stats = (callStats[label] ??= emptyCallStats());
    rankers[`${baseName} + ${label}`] = rerank(stats);
  };
  if (hasGatewayCredential()) {
    const embeddings = await embeddingRanker(app, entries);
    const bases: Record<string, Ranker> = {
      bm25,
      embeddings,
      "bm25+embeddings (RRF)": fusedRanker(bm25, embeddings),
    };
    const searchToolsStats = emptyCallStats();
    const searchToolsLabel = `searchTools (${app.config.bot.decisionModelId})`;
    callStats[searchToolsLabel] = searchToolsStats;
    rankers[searchToolsLabel] = searchToolsRanker(
      app,
      entries,
      searchToolsStats,
    );
    const memoryModelId = app.config.bot.rerankingModelId;
    for (const [name, base] of Object.entries(bases)) {
      rankers[name] = base;
      addRerank(name, `memory rerank (${memoryModelId})`, (stats) =>
        crossEncoderRanker(
          entries,
          base,
          gatewayVoyageScorer(app, memoryModelId, stats),
          stats,
        ),
      );
    }
    for (const model of VOYAGE_RERANK_MODELS) {
      const modelId = `voyage/${model}`;
      if (modelId === memoryModelId) continue;
      addRerank("bm25", `rerank (${modelId})`, (stats) =>
        crossEncoderRanker(
          entries,
          bm25,
          gatewayVoyageScorer(app, modelId, stats),
          stats,
        ),
      );
    }
    return { rankers, callStats };
  }
  const voyageKey = process.env["VOYAGE_API_KEY"]?.trim();
  if (voyageKey) {
    for (const model of VOYAGE_RERANK_MODELS) {
      addRerank("bm25", `rerank (voyage/${model} via Voyage API)`, (stats) =>
        crossEncoderRanker(
          entries,
          bm25,
          voyageApiScorer(voyageKey, model, stats),
          stats,
        ),
      );
    }
  }
  return { rankers, callStats };
}

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function derivedCases(entries: PoolEntry[]): PoolCase[] {
  const skills = entries.filter(({ kind }) => kind === "skill");
  const skillNames = new Set(skills.map(({ key }) => key));
  const cases: PoolCase[] = [];
  for (const entry of skills) {
    const description = entry.definition.description;
    const trigger = /\bUse (?:it |this )?(?:when|for|to)\b([^.]+)\./i.exec(
      description,
    );
    if (trigger) {
      cases.push({
        set: "trigger",
        category: "skill trigger clause",
        source: entry.id,
        input: trigger[1]!.trim(),
        expected: [entry.id],
      });
    }
    for (const sentence of description.split(/(?<=\.)\s+/)) {
      if (!/^(Not for|Do not use)/i.test(sentence)) continue;
      for (const [, phrase, name] of sentence.matchAll(
        /([^,;:(]+?)\s*\((?:use )?([a-z0-9-]+)\)/g,
      )) {
        if (!skillNames.has(name!) || name === entry.key) continue;
        cases.push({
          set: "neighbour",
          category: "near-neighbour skill",
          source: entry.id,
          input: phrase!.replace(/^(Not for|Do not use (it )?for|or)\s+/i, ""),
          expected: [`skill:${name}`],
        });
      }
    }
  }
  return cases;
}

function hitRank(ranked: string[], expected: string[]): number | undefined {
  const index = ranked.findIndex((id) => expected.includes(id));
  return index === -1 ? undefined : index + 1;
}

function percent(count: number, total: number): string {
  return total === 0 ? "-" : `${Math.round((100 * count) / total)}%`;
}

function recallRow(label: string, ranks: (number | undefined)[]): string {
  const cells = RECALL_KS.map((k) =>
    percent(
      ranks.filter((rank) => rank !== undefined && rank <= k).length,
      ranks.length,
    ),
  );
  return `| ${label} | ${ranks.length} | ${cells.join(" | ")} |`;
}

function hintTokensPerTurn(
  turns: string[][],
  hintById: Map<string, string>,
  noRepeat: boolean,
): number {
  const shown = new Set<string>();
  const lines: string[] = [];
  for (const hints of turns) {
    for (const id of hints) {
      if (!(noRepeat && shown.has(id))) lines.push(hintById.get(id)!);
      shown.add(id);
    }
  }
  return estimateTextTokens(lines.join("\n")) / turns.length;
}

function threadOrders(cases: PoolCase[], length: number) {
  const sameTopic = [...cases].sort((left, right) =>
    left.category.localeCompare(right.category),
  );
  const mixed = cases.map((_, index) => cases[(index * 7) % cases.length]!);
  return {
    "same-topic runs": sameTopic.slice(0, length),
    "mixed topics": mixed.slice(0, length),
  };
}

process.env["JUNIOR_STATE_ADAPTER"] ??= "memory";
process.env["JUNIOR_SECRET"] ??= "pool-recall";
process.env["JUNIOR_ENCRYPTION_KEYS"] ??=
  "measure:Wywm9DZHe0QkHOXon30I5fklwG0gdqLAzMViptFlvtI";
process.env["DATABASE_URL"] ??=
  "postgresql://junior:junior@127.0.0.1:54322/junior";
initSentry();
const casesPath = path.resolve(args.cases);
const { app, entries, alwaysOn } = await buildPool();
const poolIds = new Set(entries.map(({ id }) => id));
const { rankers, callStats } = await buildRankers(app, entries);
const evalCases = z
  .array(poolCaseSchema)
  .parse(JSON.parse(await readFile(casesPath, "utf8")))
  .filter((poolCase) => poolCase.expected.some((id) => poolIds.has(id)));
const selectedSets = args.sets
  ? new Set(z.array(caseSetSchema).parse(args.sets.split(",")))
  : undefined;
const inSelectedSets = (poolCase: PoolCase) =>
  !selectedSets || selectedSets.has(poolCase.set);
const cases = [...evalCases, ...derivedCases(entries)].filter(inSelectedSets);

console.log(
  `Pool: ${entries.length} entries (${(["skill", "tool", "mcp"] as const)
    .map(
      (kind) =>
        `${entries.filter((entry) => entry.kind === kind).length} ${kind}`,
    )
    .join(", ")}). Cases: ${cases.length}.`,
);
console.log(
  "\nAlways-on index (chars / tokens at 4 chars per token / tokens for the main model):",
);
for (const [section, text] of Object.entries(alwaysOn)) {
  console.log(
    `- ${section}: ${text.length} / ${estimateTextTokens(text)} / ${estimateModelTextTokens(text, app.config.bot.modelId)}`,
  );
}

const arms = Object.entries(rankers);
const followUps = cases.filter(({ previous }) => previous);
const queries = [
  ...new Set([
    ...cases.map(({ input }) => input),
    ...followUps.flatMap(({ previous, input }) => [
      previous!,
      `${previous}\n${input}`,
    ]),
  ]),
];
const rankings = await mapBounded(
  arms.flatMap(([name, rank]) =>
    queries.map((query) => ({ name, rank, query })),
  ),
  async ({ name, rank, query }) => ({ name, query, ids: await rank(query) }),
);
const rankingsByArm = new Map(
  arms.map(([name]) => [name, new Map<string, string[]>()]),
);
for (const { name, query, ids } of rankings) {
  rankingsByArm.get(name)!.set(query, ids);
}
const results = Object.fromEntries(
  arms.map(([name]) => {
    const byQuery = rankingsByArm.get(name)!;
    return [
      name,
      new Map(
        cases.map((poolCase) => [poolCase, byQuery.get(poolCase.input)!]),
      ),
    ];
  }),
);

console.log(
  `\n| Arm / set | Cases | ${RECALL_KS.map((k) => `R@${k}`).join(" | ")} |`,
);
console.log(`|---|---|${RECALL_KS.map(() => "---").join("|")}|`);
const sets = [...new Set(cases.map(({ set }) => set))];
for (const [name, ranked] of Object.entries(results)) {
  for (const set of sets) {
    const ranks = cases
      .filter((poolCase) => poolCase.set === set)
      .map((poolCase) => hitRank(ranked.get(poolCase)!, poolCase.expected));
    console.log(recallRow(`${name} / ${set}`, ranks));
  }
}

for (const [name, byQuery] of rankingsByArm) {
  const keyedOnBoth = followUps.map((poolCase) =>
    hitRank(
      byQuery.get(`${poolCase.previous}\n${poolCase.input}`)!,
      poolCase.expected,
    ),
  );
  const carriedOver = followUps.filter((poolCase) =>
    hitRank(
      [
        ...byQuery.get(poolCase.previous!)!.slice(0, HINT_K),
        ...byQuery.get(poolCase.input)!.slice(0, HINT_K),
      ],
      poolCase.expected,
    ),
  ).length;
  console.log(
    recallRow(`${name} / follow-up keyed on previous + current`, keyedOnBoth),
  );
  console.log(
    `${name}: follow-up target in the previous or current top ${HINT_K}: ${percent(carriedOver, followUps.length)}`,
  );
}

for (const [name, ranked] of Object.entries(results)) {
  console.log(`\nMisses at R@${HINT_K} for ${name}:`);
  for (const poolCase of cases) {
    const top = ranked.get(poolCase)!.slice(0, HINT_K);
    if (hitRank(top, poolCase.expected)) continue;
    console.log(
      `- [${poolCase.set}/${poolCase.category}] "${poolCase.input.slice(0, 90)}" want ${poolCase.expected.join("|")}, got ${top.join(", ") || "nothing"}`,
    );
  }
}

const hintById = new Map(entries.map(({ id, hint }) => [id, hint]));
const bm25Results = results["bm25"]!;
console.log(`\nHint tokens per Turn, top ${HINT_K}, bm25 ranking:`);
for (const length of [20, 50]) {
  for (const [label, order] of Object.entries(
    threadOrders(evalCases.filter(inSelectedSets), length),
  )) {
    const turns = order.map((poolCase) =>
      bm25Results.get(poolCase)!.slice(0, HINT_K),
    );
    console.log(
      `- ${turns.length} Turns, ${label}: ${hintTokensPerTurn(turns, hintById, false).toFixed(0)} without no-repeat, ${hintTokensPerTurn(turns, hintById, true).toFixed(0)} with no-repeat`,
    );
  }
}

const entriesByName = new Map<string, string[]>();
for (const { id } of entries) {
  const name = id.slice(id.indexOf(":") + 1);
  entriesByName.set(name, [...(entriesByName.get(name) ?? []), id]);
}
const sharedNames = [...entriesByName.values()]
  .filter((ids) => ids.length > 1)
  .map((ids) => ids.join(" = "));
console.log(`\nNames shared across kinds: ${sharedNames.join("; ") || "none"}`);

for (const [label, stats] of Object.entries(callStats)) {
  if (stats.ms.length === 0) continue;
  const cost =
    stats.costUsd.length > 0
      ? `, cost per call $${mean(stats.costUsd).toFixed(6)} ($${stats.costUsd.reduce((sum, value) => sum + value, 0).toFixed(4)} total)`
      : "";
  console.log(
    `${label}: ${stats.ms.length} calls, ${stats.fallbacks} fell back to the base order, p50 ${Math.round(quantile(stats.ms, 0.5))} ms, p95 ${Math.round(quantile(stats.ms, 0.95))} ms${cost}`,
  );
}
process.exit(0);
