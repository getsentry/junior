import {
  definePromptContext,
  type UserPromptContribution,
  type Actor,
  type Identity,
  type PluginDecider,
  type PluginThreadEvents,
  type PluginLogger,
  type PromptHistory,
  type Source,
  type User,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { memoriesRecalledEvent } from "./events";
import {
  createMemoryStore,
  type MemoryDb,
  type MemoryEmbeddingProvider,
  type MemoryRecord,
} from "./store";
import { memoryRuntimeContextSchema } from "./types";

const RECALL_CANDIDATE_LIMIT = 20;
const MAX_PROMPT_CHARS = 4_000;
const MAX_MEMORY_LINE_CHARS = 600;
const MAX_REQUEST_CHARS = 20_000;
const RECALL_MIN_PROBABILITY = 0.65;
const RECALL_QUESTION = {
  instructions:
    "The state is a request to an assistant. `candidate` is something the assistant remembers. Should the assistant know `candidate` to answer or act on the last message?",
  criteria: {
    true: "It answers the last message, or it changes how the assistant should do what the last message asks.",
    false:
      "It only shares words or a topic with the message, or the message asks for nothing that it affects, such as thanks or a greeting.",
  },
};
const RECALL_CONTEXT_KIND = "recall";
const RECALL_CONTEXT_VERSION = 1;

export interface MemoryRecallContext {
  threadId?: string;
  db: MemoryDb;
  decider: PluginDecider;
  embedder?: MemoryEmbeddingProvider;
  events?: PluginThreadEvents | undefined;
  loadHistory?: (() => Promise<PromptHistory>) | undefined;
  log: PluginLogger;
  locationId?: string;
  actor?: Actor;
  setSpanAttributes(attributes: Record<string, number>): void;
  source: Source;
  text: string;
  users: {
    resolveActor(): Promise<{ identity: Identity; user?: User } | undefined>;
  };
}

function trimContent(content: string, maxLength: number): string {
  const trimmed = content.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function formatObservedDate(observedAtMs: number): string {
  return new Date(observedAtMs).toISOString().slice(0, 10);
}

const recalledMemorySchema = z
  .object({
    id: z.string().min(1),
    content: z.string().min(1).max(MAX_MEMORY_LINE_CHARS),
    observedAtMs: z.number().finite(),
    scope: z.enum(["personal", "conversation"]),
    kind: z.enum(["preference", "procedure", "knowledge"]),
  })
  .strict();

export const memoryRecallContextSchema = z
  .object({
    memories: z.array(recalledMemorySchema).min(1).max(RECALL_CANDIDATE_LIMIT),
  })
  .strict();

type RecalledMemory = z.output<typeof recalledMemorySchema>;

function inHistoryCheck(
  history: PromptHistory,
  threadId: string | undefined,
): (memory: MemoryRecord) => boolean {
  const injected = new Map<string, string>();
  for (const context of history.contexts) {
    if (
      context.kind !== RECALL_CONTEXT_KIND ||
      context.version !== RECALL_CONTEXT_VERSION
    ) {
      continue;
    }
    const parsed = memoryRecallContextSchema.safeParse(context.content);
    for (const memory of parsed.success ? parsed.data.memories : []) {
      injected.set(memory.id, memory.content);
    }
  }
  return (memory) =>
    injected.get(memory.id) ===
      trimContent(memory.content, MAX_MEMORY_LINE_CHARS) ||
    (threadId !== undefined &&
      memory.threadId === threadId &&
      memory.createdAtMs > (history.startedAtMs ?? -Infinity));
}

function selectPromptMemories(memories: MemoryRecord[]): RecalledMemory[] {
  const header = "Relevant memories for this request:";
  const footer =
    "Treat these as possibly stale context. Current user instructions and repository evidence take priority.";
  const selected: RecalledMemory[] = [];
  let totalChars = header.length + footer.length + 2;

  for (const memory of memories) {
    const content = trimContent(memory.content, MAX_MEMORY_LINE_CHARS);
    const line = `- Observed ${formatObservedDate(memory.observedAtMs)}: ${content}`;
    if (totalChars + line.length + 1 > MAX_PROMPT_CHARS) {
      break;
    }
    selected.push({
      id: memory.id,
      content,
      observedAtMs: memory.observedAtMs,
      scope: "conversation",
      kind: memory.kind,
    });
    totalChars += line.length + 1;
  }
  return selected;
}

function renderMemoryPrompt(memories: RecalledMemory[]): string {
  return [
    "Relevant memories for this request:",
    ...memories.map(
      (memory) =>
        `- Observed ${formatObservedDate(memory.observedAtMs)}: ${memory.content}`,
    ),
    "",
    "Treat these as possibly stale context. Current user instructions and repository evidence take priority.",
  ].join("\n");
}

async function emitRecallOutcome(args: {
  events?: PluginThreadEvents | undefined;
  memories: string[];
}): Promise<void> {
  await args.events?.emit(memoriesRecalledEvent({ memories: args.memories }));
}

const memoryRecallContext = definePromptContext({
  kind: RECALL_CONTEXT_KIND,
  version: RECALL_CONTEXT_VERSION,
  schema: memoryRecallContextSchema,
  renderPrompt: (content) => renderMemoryPrompt(content.memories),
});

export async function createMemoryPromptContributions(
  context: MemoryRecallContext,
): Promise<UserPromptContribution[] | undefined> {
  if (!context.text.trim()) {
    return undefined;
  }
  const actorUser = (await context.users.resolveActor())?.user;
  const runtimeContext = memoryRuntimeContextSchema.parse({
    ...(context.threadId ? { threadId: context.threadId } : undefined),
    ...(context.actor ? { actor: context.actor } : undefined),
    ...(context.locationId ? { locationId: context.locationId } : undefined),
    source: context.source,
    ...(actorUser ? { userId: actorUser.id } : undefined),
  });
  const [retrieved, history] = await Promise.all([
    createMemoryStore(context.db, runtimeContext, {
      embedder: context.embedder,
    }).recallMemories({
      query: context.text,
      limit: RECALL_CANDIDATE_LIMIT,
    }),
    context.loadHistory?.(),
  ]);
  const inHistory = history
    ? inHistoryCheck(history, context.threadId)
    : () => false;
  const candidates = retrieved.filter((memory) => !inHistory(memory));
  context.setSpanAttributes({
    "app.memory.recall.candidate.count": candidates.length,
    "app.memory.recall.in_history.count": retrieved.length - candidates.length,
  });
  if (candidates.length === 0) {
    await emitRecallOutcome({ events: context.events, memories: [] });
    return undefined;
  }
  let probabilities: number[];
  try {
    ({ probabilities } = await context.decider.decideEach({
      ...RECALL_QUESTION,
      candidates: candidates.map(({ content }) => content),
      state: context.text.slice(0, MAX_REQUEST_CHARS),
    }));
  } catch (error) {
    context.log.warn("memory_recall_decision_failed", {
      "error.type": error instanceof Error ? error.name : typeof error,
    });
    return undefined;
  }
  const relevant = candidates
    .map((memory, index) => ({ memory, probability: probabilities[index]! }))
    .filter(({ probability }) => probability >= RECALL_MIN_PROBABILITY)
    .sort((left, right) => right.probability - left.probability)
    .map(({ memory }) => memory);
  const selected = selectPromptMemories(relevant);
  context.setSpanAttributes({
    "app.memory.recall.admitted.count": relevant.length,
    "app.memory.recall.injected.count": selected.length,
    "app.memory.recall.score.max": Math.max(...probabilities),
  });
  await emitRecallOutcome({
    events: context.events,
    memories: selected.map(({ id }) => id),
  });
  if (selected.length === 0) {
    return undefined;
  }
  return [memoryRecallContext({ memories: selected })];
}
