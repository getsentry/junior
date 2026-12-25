import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DISTILLED_CONTEXT_RATIO,
  KEPT_SEGMENTS_BUDGET_RATIO,
  NEWEST_SEGMENTS_KEPT,
} from "@/chat/distillation/limits";
import { mapBounded } from "@/fan-out";
import {
  DECISION_MODEL_IDS,
  decide,
  listWithLuna,
  rerank,
  RERANK_MODEL_IDS,
  retried,
  spend,
  totalSpentUsd,
  type Selection,
} from "./models";
import { keptWithin, SEGMENT_QUESTION } from "./segment-budget";
import { writeHardSegments } from "./segments";

const REPEATS = 3;
const CONCURRENCY = 4;
const WINDOW = 100_000;
const MAX_USD = 1;
const JEV = DECISION_MODEL_IDS[0]!;

type Selector = (query: string, documents: string[]) => Promise<Selection>;
const RANKERS: Record<string, Selector> = {
  "newest first": async (_, documents) => ({
    scores: documents.map((_document, index) => index),
    costUsd: 0,
    calls: 0,
    refusals: 0,
  }),
  ...Object.fromEntries(
    RERANK_MODEL_IDS.map((modelId): [string, Selector] => [
      modelId,
      (query, documents) => rerank(modelId, query, documents),
    ]),
  ),
  [JEV]: (query, documents) => decide(JEV, SEGMENT_QUESTION, query, documents),
  "openai/gpt-6-luna": listWithLuna,
};

const { cases, segments } = await writeHardSegments();
console.log(
  `${segments.length} segments written, $${totalSpentUsd().toFixed(2)} so far`,
);
const older = segments.slice(0, -NEWEST_SEGMENTS_KEPT);
const budget =
  WINDOW * DISTILLED_CONTEXT_RATIO * KEPT_SEGMENTS_BUDGET_RATIO -
  segments
    .slice(-NEWEST_SEGMENTS_KEPT)
    .reduce((sum, { tokens }) => sum + tokens, 0);
const documents = older.map(({ observations }) => observations);

const jobs = Array.from({ length: REPEATS }, (_, repeat) => repeat).flatMap(
  (repeat) =>
    cases.flatMap(({ instructions, kind, traps }, index) =>
      Object.entries(RANKERS).map(([model, select]) => ({
        index,
        kind,
        model,
        query: instructions.join("\n"),
        repeat,
        select,
        traps: traps.length,
      })),
    ),
);
const rows = await mapBounded(
  jobs,
  async ({ index, select, traps, ...job }) => {
    if (totalSpentUsd() >= MAX_USD)
      throw new Error("The cost limit is reached");
    const placeOf = (episode: number) => {
      const place = older.findIndex(
        (segment) =>
          segment.workstream === `case ${index}` && segment.episode === episode,
      );
      if (place < 0) throw new Error(`Case ${index} is in the newest segments`);
      return place;
    };
    const needed = placeOf(0);
    const trapPlaces = Array.from({ length: traps }, (_, trap) =>
      placeOf(trap + 1),
    );
    const { ms, ...selection } = await retried(async () => {
      const startedAt = performance.now();
      const selection = await select(job.query, documents);
      spend(selection.costUsd);
      return { ...selection, ms: performance.now() - startedAt };
    });
    const { scores } = selection;
    const kept = keptWithin(older, scores, budget);
    return {
      ...job,
      ...selection,
      ms,
      needed,
      trapPlaces,
      rank: scores.filter((score) => score > scores[needed]!).length + 1,
      trapsAbove: trapPlaces.filter((trap) => scores[trap]! >= scores[needed]!)
        .length,
      keptCount: kept.size,
      neededKept: kept.has(needed),
      trapsKept: trapPlaces.filter((trap) => kept.has(trap)).length,
    };
  },
  CONCURRENCY,
);

await writeFile(
  path.resolve(import.meta.dirname, "../../candidate-selection-results.json"),
  JSON.stringify(
    { spentUsd: totalSpentUsd(), budget, segments, rows },
    null,
    1,
  ),
);

console.log(
  "| Kind | Model | Needed first | Needed in top 5 | Needed kept | Cases with a trap above | Worst rank |",
);
console.log("|---|---|---|---|---|---|---|");
for (const kind of new Set(rows.map((row) => row.kind))) {
  for (const model of Object.keys(RANKERS)) {
    const own = rows.filter((row) => row.kind === kind && row.model === model);
    const each = (test: (row: (typeof own)[number]) => boolean) =>
      Array.from(
        { length: REPEATS },
        (_, repeat) =>
          own.filter((row) => row.repeat === repeat && test(row)).length,
      ).join(", ");
    console.log(
      `| ${kind} | ${model} | ${each(({ rank }) => rank === 1)} | ${each(({ rank }) => rank <= 5)} | ${each(({ neededKept }) => neededKept)} of ${own.length / REPEATS} | ${each(({ trapsAbove }) => trapsAbove > 0)} | ${Math.max(...own.map(({ rank }) => rank))} |`,
    );
  }
}
console.log(`\nTotal cost: $${totalSpentUsd().toFixed(2)}`);
process.exit(0);
