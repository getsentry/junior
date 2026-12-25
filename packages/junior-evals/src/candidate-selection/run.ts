import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as z from "zod";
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
  type CandidateQuestion,
  type Selection,
} from "./models";
import { writeSegmentThreads, type WrittenSegment } from "./segments";

const REPEATS = 3;
const WINDOWS = [100_000, 200_000];
const CONCURRENCY = 4;
const LIMITS = { memory: 20, "related-threads": 3 };

const QUESTIONS = {
  memory: {
    instructions:
      "The state is a request to an assistant. `candidate` is something the assistant remembers. Should the assistant know `candidate` to answer or act on the last message?",
    criteria: {
      true: "It answers the last message, or it changes how the assistant should do what the last message asks.",
      false:
        "It only shares words or a topic with the message, or the message asks for nothing that it affects, such as thanks or a greeting.",
    },
  },
  "related-threads": {
    instructions:
      "The state is a new request to an assistant. `candidate` is the title and summary of an earlier piece of work. Is that work about what the request asks for?",
    criteria: {
      true: "The earlier work has the same problem, or facts, decisions, or open work that the request needs.",
      false:
        "It only shares words or a broad topic with the request, or the request needs no earlier work.",
    },
  },
  segments: {
    instructions:
      "The state is the latest user instructions of a Thread, oldest first. `candidate` is a note about earlier work in that Thread. Does an agent that acts on the last instruction need the facts in `candidate`?",
    criteria: {
      true: "The note has facts, decisions, or open work for the last instruction.",
      false: "The note is about something else.",
    },
  },
} satisfies Record<string, CandidateQuestion>;

const setsSchema = z.array(
  z.object({
    name: z.string(),
    split: z.enum(["tuning", "report"]),
    candidates: z.array(z.string()),
    requests: z.array(
      z.object({
        kind: z.string(),
        previous: z.string().optional(),
        text: z.string(),
        relevant: z.array(z.number().int()),
      }),
    ),
  }),
);

type Selector = (query: string, documents: string[]) => Promise<Selection>;

function selectors(question: CandidateQuestion): Record<string, Selector> {
  return Object.fromEntries([
    ...RERANK_MODEL_IDS.map((modelId): [string, Selector] => [
      modelId,
      (query, documents) => rerank(modelId, query, documents),
    ]),
    ...DECISION_MODEL_IDS.map((modelId): [string, Selector] => [
      modelId,
      (query, documents) => decide(modelId, question, query, documents),
    ]),
  ]);
}

async function timed(select: Selector, query: string, documents: string[]) {
  return await retried(async () => {
    const startedAt = performance.now();
    const selection = await select(query, documents);
    spend(selection.costUsd);
    return { ...selection, ms: performance.now() - startedAt };
  });
}

async function measureSets(feature: "memory" | "related-threads") {
  const sets = setsSchema.parse(
    JSON.parse(
      await readFile(path.join(import.meta.dirname, `${feature}.json`), "utf8"),
    ),
  );
  const jobs = sets.flatMap(({ candidates, name, requests, split }) =>
    requests.flatMap(({ kind, previous, relevant, text }) =>
      Object.entries(selectors(QUESTIONS[feature])).flatMap(([model, select]) =>
        [...new Set([undefined, previous])].flatMap((before) =>
          Array.from({ length: REPEATS }, (_, repeat) => ({
            candidates,
            kind,
            model,
            query: before ? `${before}\n${text}` : text,
            relevant,
            repeat,
            select,
            set: name,
            split,
            variant:
              previous === undefined
                ? "no previous message"
                : before
                  ? "with previous message"
                  : "without previous message",
          })),
        ),
      ),
    ),
  );
  return await mapBounded(
    jobs,
    async ({ candidates, select, ...job }) => ({
      feature,
      ...job,
      ...(await timed(select, job.query, candidates)),
    }),
    CONCURRENCY,
  );
}

function keptWithin(
  segments: readonly WrittenSegment[],
  scores: readonly number[],
  tokens: number,
): Set<number> {
  const ranked = segments
    .map((_, index) => index)
    .sort((left, right) => scores[right]! - scores[left]!);
  const kept = new Set<number>();
  let used = 0;
  for (const index of ranked) {
    used += segments[index]!.tokens;
    if (used > tokens) break;
    kept.add(index);
  }
  return kept;
}

async function measureSegments() {
  const threads = await writeSegmentThreads();
  console.log(`Segments written, $${totalSpentUsd().toFixed(2)} so far`);
  const rankers: Record<string, Selector> = {
    "newest first": async (_, documents) => ({
      scores: documents.map((_document, index) => index),
      costUsd: 0,
      calls: 0,
      refusals: 0,
    }),
    ...selectors(QUESTIONS.segments),
    "openai/gpt-6-luna": listWithLuna,
  };
  const jobs = threads.flatMap(({ name, queries, segments }) =>
    queries.flatMap((query) =>
      Object.entries(rankers).flatMap(([model, select]) =>
        Array.from({ length: REPEATS }, (_, repeat) => ({
          model,
          query,
          repeat,
          segments,
          select,
          thread: name,
        })),
      ),
    ),
  );
  const rows = await mapBounded(
    jobs,
    async ({ model, query, repeat, segments, select, thread }) => {
      const older = segments.slice(0, -NEWEST_SEGMENTS_KEPT);
      const newestTokens = segments
        .slice(-NEWEST_SEGMENTS_KEPT)
        .reduce((sum, { tokens }) => sum + tokens, 0);
      const relevant = older.flatMap(({ workstream }, index) =>
        workstream === query.relevant ? [index] : [],
      );
      const key = older.findIndex(
        ({ episode, workstream }) =>
          workstream === query.relevant && episode === query.key,
      );
      const { calls, costUsd, ms, refusals, scores } = await timed(
        select,
        query.instructions.join("\n"),
        older.map(({ observations }) => observations),
      );
      return {
        feature: "segments" as const,
        thread,
        kind: query.kind,
        instruction: query.instructions.at(-1),
        model,
        repeat,
        ms,
        costUsd,
        calls,
        refusals,
        scores,
        relevant,
        keyRank:
          key < 0
            ? undefined
            : scores.filter((score) => score > scores[key]!).length + 1,
        windows: Object.fromEntries(
          WINDOWS.map((window) => {
            const kept = keptWithin(
              older,
              scores,
              window * DISTILLED_CONTEXT_RATIO * KEPT_SEGMENTS_BUDGET_RATIO -
                newestTokens,
            );
            return [
              window,
              {
                kept: kept.size,
                relevantKept: relevant.filter((index) => kept.has(index))
                  .length,
                keyKept: key < 0 || kept.has(key),
              },
            ];
          }),
        ),
      };
    },
    CONCURRENCY,
  );
  return { rows, threads };
}

type SetRow = Awaited<ReturnType<typeof measureSets>>[number];

function admitted(row: SetRow, cutoff: number): number[] {
  return row.scores
    .map((score, index) => ({ index, score }))
    .filter(({ score }) => score >= cutoff)
    .sort((left, right) => right.score - left.score)
    .slice(0, LIMITS[row.feature])
    .map(({ index }) => index);
}

function outcome(rows: readonly SetRow[], cutoff: number) {
  let kept = 0;
  let relevant = 0;
  let wrong = 0;
  let empty = 0;
  let emptyWithItem = 0;
  for (const row of rows) {
    const items = admitted(row, cutoff);
    const right = items.filter((index) => row.relevant.includes(index)).length;
    kept += right;
    wrong += items.length - right;
    relevant += row.relevant.length;
    if (row.relevant.length > 0) continue;
    empty += 1;
    if (items.length > 0) emptyWithItem += 1;
  }
  return {
    kept,
    relevant,
    wrong,
    empty,
    emptyWithItem,
    f1: (2 * kept) / (kept + wrong + relevant),
  };
}

function bestCutoff(rows: readonly SetRow[]): number {
  const cutoffs = Array.from({ length: 99 }, (_, index) => (index + 1) / 100);
  const scored = cutoffs.map((cutoff) => ({
    cutoff,
    f1: outcome(rows, cutoff).f1,
  }));
  const best = Math.max(...scored.map(({ f1 }) => f1));
  const tied = scored.filter(({ f1 }) => f1 === best);
  return tied[Math.floor(tied.length / 2)]!.cutoff;
}

function percentile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[
    Math.min(sorted.length - 1, Math.floor(sorted.length * share))
  ]!;
}

function costAndTime(rows: readonly { costUsd: number; ms: number }[]): string {
  const cost = rows.reduce((sum, { costUsd }) => sum + costUsd, 0);
  const times = rows.map(({ ms }) => ms);
  return `$${(cost / rows.length).toFixed(6)} | ${Math.round(percentile(times, 0.5))} / ${Math.round(percentile(times, 0.95))} ms`;
}

function reportSets(rows: readonly SetRow[]): void {
  const feature = rows[0]!.feature;
  for (const hidden of ["with previous message", "without previous message"]) {
    const shown = rows.filter(({ variant }) => variant !== hidden);
    if (shown.length === rows.length) continue;
    console.log(
      `\n## ${feature}, follow-ups ${hidden === "with previous message" ? "without" : "with"} the previous message`,
    );
    printSets(shown);
  }
  if (rows.every(({ variant }) => variant === "no previous message")) {
    console.log(`\n## ${feature}`);
    printSets(rows);
  }
}

function printSets(rows: readonly SetRow[]): void {
  console.log(
    "| Model | Cutoff | Relevant kept | Irrelevant let in | Empty requests with an item | Refused | Cost | p50 / p95 |",
  );
  console.log("|---|---|---|---|---|---|---|---|");
  for (const model of new Set(rows.map((row) => row.model))) {
    const own = rows.filter((row) => row.model === model);
    const report = own.filter(({ split }) => split === "report");
    const best = bestCutoff(own.filter(({ split }) => split === "tuning"));
    const cutoffs = model.startsWith("voyage/") ? [0.55, best] : [best];
    for (const cutoff of cutoffs) {
      const repeats = Array.from({ length: REPEATS }, (_, repeat) =>
        outcome(
          report.filter((row) => row.repeat === repeat),
          cutoff,
        ),
      );
      const first = repeats[0]!;
      const each = (key: "emptyWithItem" | "kept" | "wrong") =>
        repeats.map((result) => result[key]).join(", ");
      console.log(
        `| ${model} | ${cutoff} | ${each("kept")} of ${first.relevant} | ${each("wrong")} | ${each("emptyWithItem")} of ${first.empty} | ${own.reduce((total, { refusals }) => total + refusals, 0)} | ${costAndTime(own)} |`,
      );
    }
  }
}

function reportSegments(
  rows: Awaited<ReturnType<typeof measureSegments>>["rows"],
): void {
  console.log("\n## segments");
  console.log(
    `| Model | ${WINDOWS.map((window) => `Relevant kept, ${window / 1000}k | Irrelevant kept, ${window / 1000}k | Key kept, ${window / 1000}k`).join(" | ")} | Worst key rank | Cost | p50 / p95 |`,
  );
  console.log(`|---|${"---|".repeat(WINDOWS.length * 3 + 3)}`);
  for (const model of new Set(rows.map((row) => row.model))) {
    const own = rows.filter((row) => row.model === model);
    const cells = WINDOWS.flatMap((window) => {
      const repeats = Array.from({ length: REPEATS }, (_, repeat) =>
        own.filter((row) => row.repeat === repeat),
      );
      const sum = (
        value: (row: (typeof own)[number]) => number,
        separator = ", ",
      ) =>
        repeats
          .map((part) => part.reduce((total, row) => total + value(row), 0))
          .join(separator);
      return [
        `${sum((row) => row.windows[window]!.relevantKept)} of ${repeats[0]!.reduce((total, row) => total + row.relevant.length, 0)}`,
        sum(
          (row) =>
            row.windows[window]!.kept - row.windows[window]!.relevantKept,
        ),
        `${sum((row) => Number(row.windows[window]!.keyKept))} of ${repeats[0]!.length}`,
      ];
    });
    console.log(
      `| ${model} | ${cells.join(" | ")} | ${Math.max(...own.map(({ keyRank = 0 }) => keyRank))} | ${costAndTime(own)} |`,
    );
  }
}

async function save(results: Record<string, unknown>): Promise<void> {
  await writeFile(
    path.resolve(
      import.meta.dirname,
      "../..",
      process.env["CANDIDATE_SELECTION_OUTPUT"] ??
        "candidate-selection-results.json",
    ),
    JSON.stringify({ spentUsd: totalSpentUsd(), ...results }, null, 1),
  );
}

const memory = await measureSets("memory");
reportSets(memory);
await save({ memory });
const relatedThreads = await measureSets("related-threads");
reportSets(relatedThreads);
await save({ memory, relatedThreads });
const segments = await measureSegments();
reportSegments(segments.rows);
await save({ memory, relatedThreads, segments });
console.log(`\nTotal cost: $${totalSpentUsd().toFixed(2)}`);
process.exit(0);
