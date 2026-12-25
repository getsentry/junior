import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import * as z from "zod";
import { NEWEST_SEGMENTS_KEPT } from "@/chat/distillation/limits";
import { renderSegment, type SourceEntry } from "@/chat/distillation/history";
import {
  DISTILLATION_SYSTEM,
  distillationUser,
} from "@/chat/distillation/prompt";
import { estimateModelTextTokens } from "@/chat/pi/token-estimate";
import { mapBounded } from "@/fan-out";
import { luna, MAIN_MODEL_ID, retried, spend } from "./models";

const SEGMENT_OUTPUT_TOKENS = 1_250;
const FIRST_TIMESTAMP = Date.parse("2026-02-02T08:00:00Z");
const EPISODE_MS = 47 * 60_000;
const WRITER_SYSTEM = `You write the raw history of one Turn between a person and a coding agent, as test data. You get a short account of what happened. Invent realistic messages that show exactly that: the request of the person, tool calls, tool results, and the final answer.

- Write 8 to 14 messages, about 2,500 words in all. Tool results take most of the text: log lines, code, query results, and test output with invented values.
- Every fact in the account must be in the messages. Do not add decisions that are not in the account.
- Do not mention other topics, and do not call it an episode, an account, or test data.
- Use no real people, companies, or credentials.`;

const threadsSchema = z.array(
  z.object({
    name: z.string(),
    workstreams: z.array(
      z.object({
        id: z.string(),
        start: z.number(),
        gapAfter: z.number(),
        episodes: z.array(z.string()),
      }),
    ),
    queries: z.array(
      z.object({
        kind: z.string(),
        relevant: z.string(),
        key: z.number().int(),
        instructions: z.array(z.string()).length(3),
      }),
    ),
  }),
);
const episodeSchema = z.object({ at: z.number(), account: z.string() });
const hardCasesSchema = z.object({
  background: z.array(z.string()),
  cases: z.array(
    z.object({
      kind: z.string(),
      instructions: z.array(z.string()).length(3),
      needed: episodeSchema,
      traps: z.array(episodeSchema),
    }),
  ),
});
const turnSchema = z.object({
  messages: z
    .array(
      z.object({
        from: z.enum(["person", "agent", "tool"]),
        toolName: z.string().describe("The tool. Empty for other messages."),
        text: z.string(),
      }),
    )
    .min(4),
});
const observationsSchema = z.object({
  observations: z.string().min(1).describe("One dated observation per line."),
});
type SegmentThread = z.output<typeof threadsSchema>[number];

export interface WrittenSegment {
  workstream: string;
  episode: number;
  observations: string;
  tokens: number;
}

function sourceEntry(
  message: z.output<typeof turnSchema>["messages"][number],
  seq: number,
  timestamp: number,
): SourceEntry {
  const content = [{ type: "text" as const, text: message.text }];
  if (message.from === "person") {
    return {
      seq,
      tokens: 0,
      authority: "instruction",
      message: { role: "user", content, timestamp },
    };
  }
  return {
    seq,
    tokens: 0,
    authority: undefined,
    message:
      message.from === "tool"
        ? {
            role: "toolResult",
            toolCallId: `call_${seq}`,
            toolName: message.toolName || "bash",
            content,
            isError: false,
            timestamp,
          }
        : ({ role: "assistant", content, timestamp } as AssistantMessage),
  };
}

async function writeSegment(
  position: number,
  {
    account,
    episode,
    workstream,
  }: {
    account: string;
    episode: number;
    workstream: string;
  },
): Promise<WrittenSegment> {
  const startedAt = FIRST_TIMESTAMP + position * EPISODE_MS;
  const date = new Date(startedAt).toISOString().slice(0, 10);
  const turn = await retried(() =>
    luna.completeObject({
      system: WRITER_SYSTEM,
      prompt: `What happened:\n${account}`,
      schema: turnSchema,
    }),
  );
  spend(turn.costUsd);
  const entries = turn.object.messages.map((message, index) =>
    sourceEntry(message, position * 20 + index + 1, startedAt + index * 60_000),
  );
  const observed = await retried(() =>
    luna.completeObject({
      system: DISTILLATION_SYSTEM,
      prompt: `${distillationUser({
        date,
        messages: renderSegment(entries),
        priorObservations: undefined,
      })}\nWrite at most ${SEGMENT_OUTPUT_TOKENS} tokens.`,
      schema: observationsSchema,
      maxTokens: SEGMENT_OUTPUT_TOKENS * 2,
    }),
  );
  spend(observed.costUsd);
  const observations = `Date: ${date}\n${observed.object.observations.trim()}`;
  return {
    workstream,
    episode,
    observations,
    tokens: estimateModelTextTokens(observations, MAIN_MODEL_ID),
  };
}

interface PlacedEpisode {
  account: string;
  at: number;
  episode: number;
  workstream: string;
}

function placedEpisodes(
  workstreams: SegmentThread["workstreams"],
): PlacedEpisode[] {
  return workstreams.flatMap(({ episodes, gapAfter, id, start }) =>
    episodes.map((account, episode) => ({
      account,
      at: start + episode * 1.7 + (episode >= 5 ? gapAfter : 0),
      episode,
      workstream: id,
    })),
  );
}

async function writeSegments(
  episodes: readonly PlacedEpisode[],
): Promise<WrittenSegment[]> {
  return await mapBounded(
    [...episodes].sort((left, right) => left.at - right.at),
    (episode, index) => writeSegment(index, episode),
  );
}

async function readCases<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(
    JSON.parse(await readFile(path.join(import.meta.dirname, file), "utf8")),
  );
}

export async function writeSegmentThreads() {
  const threads = await readCases("segments.json", threadsSchema);
  return await mapBounded(threads, async (thread) => ({
    name: thread.name,
    queries: thread.queries,
    segments: await writeSegments(placedEpisodes(thread.workstreams)),
  }));
}

export async function writeHardSegments() {
  const [threads, { background, cases }] = await Promise.all([
    readCases("segments.json", threadsSchema),
    readCases("segments-hard.json", hardCasesSchema),
  ]);
  const placed = cases.flatMap(({ needed, traps }, index) =>
    [needed, ...traps].map((source, episode) => ({
      ...source,
      episode,
      workstream: `case ${index}`,
    })),
  );
  const episodes = [
    ...placedEpisodes(
      threads
        .flatMap(({ workstreams }) => workstreams)
        .filter(({ id }) => background.includes(id)),
    ),
    ...placed,
  ].sort((left, right) => left.at - right.at);
  const newest = episodes.slice(-NEWEST_SEGMENTS_KEPT);
  if (newest.some((episode) => placed.includes(episode))) {
    throw new Error("A case is in the newest segments, which are always kept");
  }
  const segments = await writeSegments(episodes);
  return { cases, segments };
}
