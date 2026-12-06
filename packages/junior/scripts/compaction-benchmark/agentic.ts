import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { distillationChain, type ArmContext, type Tier2Item } from "./arms";
import type { BenchMessage, CompactionPoint } from "./history";
import { composeContext } from "./lore";
import {
  MODELS,
  mapLimit,
  type ChatMessage,
  type ChatToolCall,
  type ToolSpec,
} from "./models";
import {
  isPass,
  scoreTier1Answer,
  scoreTier2Answer,
  wilson,
  type ProbeResult,
} from "./report";
import { loadArms, loadData, probeQueries, type StageContext } from "./stages";
import type { Tier1Fact } from "./tier1";

/** Arms that answer agentic probes by default. */
const AGENTIC_ARMS = ["empty", "recorded", "distill-gpt-6-luna"];
/** Tool rounds before a probe must answer. */
const MAX_STEPS = 5;
/** Steps a dry run prices per probe. */
const ESTIMATED_STEPS = 3;
const SEARCH_LIMIT = 8;
const EXCERPT_CHARS = 300;
const READ_CHARS = 4_000;
const K1 = 1.2;
const B = 0.75;

const SYSTEM = `You continue earlier work in a long Conversation. The context below is what you still remember after compaction. The removed history of this Conversation is searchable: searchConversationEvents finds events by words, and readConversationEvent reads one event in full. Search when the context does not settle the answer. Then reply with the answer value only, or "unknown".`;

const TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "searchConversationEvents",
      description:
        "Search the removed history of this Conversation by words, such as a path, ID or name. Returns matching events with their seq and an excerpt.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", maxLength: 200 },
          limit: { type: "integer", minimum: 1, maximum: SEARCH_LIMIT },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "readConversationEvent",
      description: "Read the full text of one event by its seq.",
      parameters: {
        type: "object",
        properties: { seq: { type: "integer", minimum: 0 } },
        required: ["seq"],
      },
    },
  },
];

function terms(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9_./#-]{2,}/g) ?? [];
}

/**
 * In-memory BM25 over one point's removed messages. Production search adds
 * embeddings, so this tool is a lower bound for it.
 */
function eventIndex(messages: readonly BenchMessage[]) {
  const docs = messages.map((message) => {
    const counts = new Map<string, number>();
    const words = terms(message.text);
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { message, counts, length: words.length };
  });
  const frequency = new Map<string, number>();
  for (const doc of docs) {
    for (const word of doc.counts.keys()) {
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
    }
  }
  const meanLength =
    docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(docs.length, 1);
  return {
    search(query: string, limit = SEARCH_LIMIT): string {
      const wanted = [...new Set(terms(query))];
      const hits = docs
        .map((doc) => {
          let score = 0;
          for (const word of wanted) {
            const tf = doc.counts.get(word) ?? 0;
            if (!tf) continue;
            const df = frequency.get(word) ?? 0;
            const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
            const norm = tf / (1 - B + (B * doc.length) / (meanLength || 1));
            score += (idf * (norm * (K1 + 1))) / (norm + K1);
          }
          return { doc, score };
        })
        .filter((hit) => hit.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.min(limit, SEARCH_LIMIT));
      if (!hits.length) return JSON.stringify({ events: [] });
      return JSON.stringify({
        events: hits.map(({ doc }) => {
          const lower = doc.message.text.toLowerCase();
          const at = Math.max(
            0,
            Math.min(
              ...wanted
                .map((word) => lower.indexOf(word))
                .filter((i) => i >= 0),
            ) -
              EXCERPT_CHARS / 3,
          );
          return {
            seq: doc.message.seq,
            role: doc.message.role,
            excerpt: doc.message.text.slice(at, at + EXCERPT_CHARS),
          };
        }),
      });
    },
    read(seq: number): string {
      const doc = docs.find((entry) => entry.message.seq === seq);
      return doc
        ? JSON.stringify({ seq, text: doc.message.text.slice(0, READ_CHARS) })
        : JSON.stringify({ error: `No removed event has seq ${seq}.` });
    },
  };
}

function parseArgs(call: ChatToolCall): Record<string, unknown> {
  try {
    return JSON.parse(call.function.arguments || "{}") as Record<
      string,
      unknown
    >;
  } catch {
    return {};
  }
}

/** One agentic probe: Opus answers with multi-step search over removed history. */
async function answerAgentic(args: {
  ctx: StageContext;
  arm: string;
  point: CompactionPoint;
  context: string;
  question: string;
}): Promise<{ answer: string; costUsd: number }> {
  const index = eventIndex(args.point.dropped);
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: [
        { type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } },
      ],
    },
    {
      role: "user",
      content: `<context>\n${args.context}\n</context>\n\n${args.question}`,
    },
  ];
  let cost = 0;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    if (step === MAX_STEPS - 1) {
      messages.push({ role: "user", content: "Answer now, without tools." });
    }
    const result = await args.ctx.chat({
      stage: `agentic-probe-${args.arm}`,
      modelId: MODELS.opus,
      messages,
      tools: TOOLS,
      maxTokens: 1_000,
      expectedOutputTokens: 150,
      cachedPrefixTokens: 0,
    });
    cost += result.costUsd;
    if (result.placeholder) {
      if (step + 1 >= ESTIMATED_STEPS) {
        return { answer: "", costUsd: cost };
      }
      messages.push({ role: "assistant", content: "x ".repeat(100) });
      messages.push({ role: "user", content: "x ".repeat(1_500) });
      continue;
    }
    if (!result.toolCalls.length) {
      return { answer: result.text, costUsd: cost };
    }
    messages.push({
      role: "assistant",
      content: result.text || null,
      tool_calls: result.toolCalls,
    });
    for (const call of result.toolCalls) {
      const parsed = parseArgs(call);
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content:
          call.function.name === "readConversationEvent"
            ? index.read(Number(parsed["seq"]))
            : index.search(
                String(parsed["query"] ?? ""),
                Number(parsed["limit"] ?? SEARCH_LIMIT),
              ),
      });
    }
  }
  return { answer: "unknown", costUsd: cost };
}

/**
 * Plan #334: answer the same Tier 1 and Tier 2 probes with Opus and
 * multi-step event search over the removed history, instead of one Luna
 * call with keyword results pasted in. Writes `agentic-probes.json`.
 */
export async function agenticProbe(
  ctx: StageContext,
  options: { arms?: string[]; points?: number[]; tiers?: number[] } = {},
): Promise<ProbeResult[]> {
  const { points, turns } = loadData(ctx.dir);
  const queries = probeQueries(points, turns);
  const names = options.arms ?? AGENTIC_ARMS;
  const arms: Record<string, ArmContext[]> = loadArms(ctx.dir);
  if (names.includes("distill-gpt-6-luna") && !arms["distill-gpt-6-luna"]) {
    arms["distill-gpt-6-luna"] = await distillationChain(
      points,
      MODELS.luna,
      ctx.call,
    );
  }
  const wanted = options.points ? new Set(options.points) : undefined;
  const tiers = new Set(options.tiers ?? [1, 2]);
  const facts = (
    JSON.parse(readFileSync(join(ctx.dir, "tier1.json"), "utf8")) as Tier1Fact[]
  ).filter((fact) => tiers.has(1) && (!wanted || wanted.has(fact.point)));
  const items = (
    JSON.parse(readFileSync(join(ctx.dir, "tier2.json"), "utf8")) as Tier2Item[]
  ).filter((item) => tiers.has(2) && (!wanted || wanted.has(item.point)));
  const jobs = names.flatMap((arm) => [
    ...facts.map((fact) => ({ arm, tier: 1 as const, fact })),
    ...items.map((item) => ({ arm, tier: 2 as const, item })),
  ]);
  console.log(
    `agentic probes: ${facts.length} Tier 1 + ${items.length} Tier 2 per arm, ${names.length} arms, ${jobs.length} probes`,
  );
  const results = await mapLimit(jobs, 6, async (job): Promise<ProbeResult> => {
    const pointIndex = job.tier === 1 ? job.fact.point : job.item.point;
    const entry =
      job.arm === "empty"
        ? undefined
        : arms[job.arm]!.find((context) => context.point === pointIndex);
    const context = entry
      ? composeContext(
          entry,
          job.tier === 1 ? queries.tier1(job.fact) : queries.tier2(job.item),
        )
      : "";
    const question =
      job.tier === 1
        ? `Earlier work used a ${job.fact.kind} value at ▢▢▢ in this action:\n<action>${job.fact.maskedUse}</action>\nWhich value fills ▢▢▢?`
        : job.item.question;
    const { answer, costUsd } = await answerAgentic({
      ctx,
      arm: job.arm,
      point: points[pointIndex]!,
      context,
      question,
    });
    const scored =
      job.tier === 1
        ? { recall: scoreTier1Answer(job.fact, answer), leaked: 0 }
        : scoreTier2Answer(job.item, answer);
    return {
      arm: job.arm,
      withRaw: true,
      tier: job.tier,
      id: job.tier === 1 ? `${job.fact.point}:${job.fact.key}` : job.item.id,
      point: pointIndex,
      age: job.tier === 1 ? job.fact.age : 0,
      ...scored,
      costUsd,
    };
  });
  if (!ctx.dryRun) {
    writeFileSync(
      join(ctx.dir, "agentic-probes.json"),
      JSON.stringify(results, null, 1),
    );
    console.log(agenticReport(ctx.dir).join("\n"));
  }
  return results;
}

/** Recall and pass rate per arm and tier for the agentic probes. */
function agenticReport(dir: string): string[] {
  const path = join(dir, "agentic-probes.json");
  if (!existsSync(path)) return [];
  const results = JSON.parse(readFileSync(path, "utf8")) as ProbeResult[];
  const lines = [
    "| arm | tier | n | recall | pass [95% CI] | leaks | $ |",
    "|---|---|---:|---:|---|---:|---:|",
  ];
  for (const arm of new Set(results.map((row) => row.arm))) {
    for (const tier of [1, 2] as const) {
      const rows = results.filter(
        (row) => row.arm === arm && row.tier === tier,
      );
      if (!rows.length) continue;
      const passes = rows.filter(isPass).length;
      const [low = 0, high = 0] = wilson(passes, rows.length);
      const recall =
        rows.reduce((sum, row) => sum + row.recall, 0) / rows.length;
      lines.push(
        `| ${arm} | ${tier} | ${rows.length} | ${(recall * 100).toFixed(1)}% | ${((passes / rows.length) * 100).toFixed(1)}% [${(low * 100).toFixed(1)}–${(high * 100).toFixed(1)}] | ${rows.reduce((sum, row) => sum + row.leaked, 0)} | ${rows.reduce((sum, row) => sum + row.costUsd, 0).toFixed(2)} |`,
      );
    }
  }
  return lines;
}
