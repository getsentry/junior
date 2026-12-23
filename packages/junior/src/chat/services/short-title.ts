import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { completeText, ThreadModelCost } from "@/chat/core-model";
import { logWarn } from "@/chat/logging";

export const SHORT_TITLE_MAX_LENGTH = 60;

export type ShortTitleKind = "conversation" | "run" | "task";

const SOURCE_TEXT_MAX_LENGTH: Record<ShortTitleKind, number> = {
  conversation: 500,
  run: 2000,
  task: 500,
};

const SOURCE_LABELS: Record<ShortTitleKind, string> = {
  conversation: "First user message",
  run: "Task input",
  task: "Task instruction",
};

const TITLE_PROMPTS: Record<ShortTitleKind, string[]> = {
  conversation: [
    "Generate a concise 5-8 word conversation title from the first user message below.",
    "Capture the user's main request.",
    "Reply with ONLY the title, with no quotes or trailing punctuation.",
  ],
  run: [
    "Generate a concise 5-8 word title for one task run from its task input below.",
    "Capture what this run is about. Prefer the specific event or subject over the task wording.",
    "Reply with ONLY the title, with no quotes or trailing punctuation.",
  ],
  task: [
    "Generate a concise 5-8 word task title from the task instruction below.",
    "Capture the task's main purpose.",
    "Reply with ONLY the title, with no quotes or trailing punctuation.",
  ],
};

export function normalizeShortTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, SHORT_TITLE_MAX_LENGTH);
}

export function fallbackShortTitle(
  sourceText: string,
  fallback = "Untitled",
): string {
  const firstLine =
    sourceText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  return normalizeShortTitle(firstLine) || fallback;
}

export async function generateShortTitle(
  app: Pick<BaseContext, "config" | "state"> &
    Pick<ThreadsContext, "stores"> &
    GatewayProvidersContext,
  args: {
    completeText: typeof completeText;
    context?: string[] | undefined;
    cost: ThreadModelCost;
    kind: ShortTitleKind;
    modelId: string;
    sourceText: string;
    signal?: AbortSignal | undefined;
  },
): Promise<string | undefined> {
  args.signal?.throwIfAborted();
  const sourceText = args.sourceText.trim();
  if (!sourceText) return undefined;

  try {
    const result = await args.completeText(app, {
      signal: args.signal,
      modelId: args.modelId,
      operation: `${args.kind}_title`,
      cost: args.cost,
      messages: [
        {
          role: "user",
          content: [
            ...TITLE_PROMPTS[args.kind],
            "",
            `${SOURCE_LABELS[args.kind]}: ${sourceText.slice(0, SOURCE_TEXT_MAX_LENGTH[args.kind])}`,
            ...(args.context?.length
              ? [
                  "",
                  "Linked objects:",
                  ...args.context.map((line) => `- ${line}`),
                  "",
                  "When the message refers to a linked object, name it by its number and title, for example: Fix #123: Login fails on Safari.",
                ]
              : []),
          ].join("\n"),
          timestamp: Date.now(),
        },
      ],
      metadata: {
        modelId: args.modelId,
      },
    });
    args.signal?.throwIfAborted();
    const title = normalizeShortTitle(result.text);
    return title || undefined;
  } catch (error) {
    args.signal?.throwIfAborted();
    logWarn(`${args.kind}.title.generation.failed`, {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

export async function resolveTaskTitle(
  app: Pick<BaseContext, "config" | "state"> &
    Pick<ThreadsContext, "stores"> &
    GatewayProvidersContext,
  args: {
    completeText: typeof completeText;
    cost: ThreadModelCost;
    instruction: string;
    modelId: string;
    title?: string | null | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<string | undefined> {
  const explicit = normalizeShortTitle(args.title ?? "");
  if (explicit) return explicit;
  return generateShortTitle(app, {
    completeText: args.completeText,
    cost: args.cost,
    kind: "task",
    modelId: args.modelId,
    sourceText: args.instruction,
    signal: args.signal,
  });
}
