import type { BaseContext } from "@/base-context";
import type { StateAdapter } from "chat";
import * as z from "zod";

const RUN_LIST_PREFIX = "junior:event_automation_runs:v1";
const RUN_LIST_BURST_ROOM = 100;

const runEntrySchema = z.union([
  z.object({ atMs: z.number().finite(), id: z.string().min(1) }).strict(),
  z.object({ reset: z.literal(true) }).strict(),
]);

type RunEntry = z.output<typeof runEntrySchema>;

function runListKey(automationId: string): string {
  return `${RUN_LIST_PREFIX}:${automationId}`;
}

function runListMaxLength(app: Pick<BaseContext, "config">): number {
  return app.config.bot.maxEventAutomationRuns + RUN_LIST_BURST_ROOM;
}

async function appendRunEntry(
  app: Pick<BaseContext, "config">,
  state: StateAdapter,
  automationId: string,
  entry: RunEntry,
): Promise<void> {
  await state.connect();
  await state.appendToList(runListKey(automationId), entry, {
    maxLength: runListMaxLength(app),
    ttlMs: app.config.bot.eventAutomationRunWindowMs,
  });
}

function describeRunWindow(windowMs: number): string {
  const units: Array<[string, number]> = [
    ["day", 24 * 60 * 60 * 1000],
    ["hour", 60 * 60 * 1000],
    ["minute", 60 * 1000],
    ["second", 1000],
  ];
  for (const [unit, unitMs] of units) {
    if (windowMs % unitMs === 0) {
      const count = windowMs / unitMs;
      return count === 1 ? unit : `${count} ${unit}s`;
    }
  }
  return `${windowMs} ms`;
}

export function eventAutomationRunLimitReason(
  app: Pick<BaseContext, "config">,
): string {
  const window = describeRunWindow(app.config.bot.eventAutomationRunWindowMs);
  return (
    `This automation reached its limit of ${app.config.bot.maxEventAutomationRuns} runs per ${window}. ` +
    "Check that its trigger is not too broad, then resume it."
  );
}

function hasRunKey(entries: readonly RunEntry[], runKey: string): boolean {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if ("reset" in entry) return false;
    if (entry.id === runKey) return true;
  }
  return false;
}

export async function admitEventAutomationRun(
  app: Pick<BaseContext, "config" | "state">,
  args: {
    automationId: string;
    nowMs: number;
    runKey: string;
    state?: StateAdapter;
  },
): Promise<"allowed" | "limited"> {
  const state = args.state ?? app.state;
  await state.connect();
  const readEntries = async () => {
    const values = await state.getList(runListKey(args.automationId));
    const entries = values.flatMap((value) => {
      const entry = runEntrySchema.safeParse(value);
      return entry.success ? [entry.data] : [];
    });
    return { entries, length: values.length };
  };
  if (!hasRunKey((await readEntries()).entries, args.runKey)) {
    await appendRunEntry(app, state, args.automationId, {
      atMs: args.nowMs,
      id: args.runKey,
    });
  }
  const windowStartMs = args.nowMs - app.config.bot.eventAutomationRunWindowMs;
  const { entries, length } = await readEntries();
  let lastReset = -1;
  for (const [index, entry] of entries.entries()) {
    if ("reset" in entry) lastReset = index;
  }
  const oldest = entries[0];
  const full =
    lastReset === -1 &&
    length >= runListMaxLength(app) &&
    oldest !== undefined &&
    "atMs" in oldest &&
    oldest.atMs > windowStartMs;
  const runKeys = new Set<string>();
  for (const entry of entries.slice(lastReset + 1)) {
    if ("reset" in entry) continue;
    if (entry.atMs > windowStartMs) {
      runKeys.add(entry.id);
    }
    if (entry.id === args.runKey) {
      return full || runKeys.size > app.config.bot.maxEventAutomationRuns
        ? "limited"
        : "allowed";
    }
  }
  return "limited";
}

export async function clearEventAutomationRuns(
  app: Pick<BaseContext, "config" | "state">,
  automationId: string,
): Promise<void> {
  await appendRunEntry(app, app.state, automationId, { reset: true });
}
