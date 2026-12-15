import type { Message, UserMessage } from "@earendil-works/pi-ai";
import type { MessageProvenance } from "@/core/history/items";
import type { HostEvent } from "@/core/history/write";
import { mapBounded } from "@/fan-out";
import type {
  FragmentDiagnostics,
  LoaderDiagnostics,
  PromptDiagnostics,
} from "@/core/prompt/diagnostics";
import {
  inputFormatOf,
  type FragmentMessage,
  type FragmentWithEvents,
  type LoadedValues,
  type Loader,
  type PromptBuildContext,
  type PromptLayout,
  type Skip,
} from "@/core/prompt/layout";
import { foldLeadingSystemMessages } from "@/core/prompt/system-messages";

export type PromptMessage =
  | {
      source: "fragment";
      fragment: string;
      message: Message;
      events: HostEvent[];
    }
  | {
      source: "input";
      inputIds: readonly [string, ...string[]];
      message: UserMessage;
      provenance: MessageProvenance;
    };

export async function assemblePrompt(
  layout: PromptLayout,
  ctx: PromptBuildContext,
  { signal }: { signal: AbortSignal },
): Promise<{
  baseSystemPrompt: string;
  systemPrompt: string;
  messages: Message[];
  newMessages: PromptMessage[];
  diagnostics: PromptDiagnostics;
}> {
  signal.throwIfAborted();
  const disabled = new Set<object>();
  const needed = new Set<Loader<unknown>>();
  for (const item of layout.messages) {
    const { enabled } = item;
    if (enabled && !inFragment(item.name, () => enabled(ctx))) {
      disabled.add(item);
    } else if (item.loader) {
      needed.add(item.loader);
    }
  }

  const values: LoadedValues = { ctx };
  const runs = await mapBounded(needed, async (source) => ({
    source,
    ...(await runLoader(source, values, signal)),
  }));
  signal.throwIfAborted();
  for (const { source, diagnostics, error } of runs) {
    if (source.optional) {
      continue;
    }
    if (diagnostics.status === "failed") {
      throw new Error(`Loader "${source.label}" failed`, { cause: error });
    }
    if (diagnostics.status === "timed_out") {
      throw new Error(
        `Loader "${source.label}" timed out after ${source.timeoutMs} ms`,
      );
    }
  }

  const stepTime = Date.now();
  const fragments: FragmentDiagnostics[] = [];
  const newMessages: PromptMessage[] = [];
  for (const item of layout.messages) {
    const { name } = item;
    if (disabled.has(item)) {
      fragments.push({ name, field: "messages", status: "disabled" });
      continue;
    }
    const formatInputs = inputFormatOf(item);
    if (formatInputs) {
      const groups = inFragment(name, () => formatInputs(ctx.inputs, values));
      for (const { inputs: group, prompt } of groups) {
        const [first, ...rest] = group;
        if (!first) continue;
        newMessages.push({
          source: "input",
          inputIds: [first.inputId, ...rest.map(({ inputId }) => inputId)],
          message: { ...prompt.message, timestamp: first.sentAt.getTime() },
          provenance: prompt.provenance,
        });
      }
      fragments.push({ name, field: "messages", status: "included" });
      continue;
    }
    const output = inFragment(name, () => item.render(values));
    if (isSkip(output)) {
      fragments.push({
        name,
        field: "messages",
        status: "skipped",
        reason: output.skipped,
      });
      continue;
    }
    fragments.push({ name, field: "messages", status: "included" });
    for (const { message, events } of fragmentEntries(output)) {
      newMessages.push({
        source: "fragment",
        fragment: name,
        message: { ...message, timestamp: stepTime },
        events,
      });
    }
  }
  const baseSystemPrompt = layout.systemPrompt
    .map(({ text }) => text)
    .join("\n\n");
  return {
    baseSystemPrompt,
    ...foldLeadingSystemMessages(baseSystemPrompt, [
      ...ctx.history,
      ...newMessages.map(({ message }) => message),
    ]),
    newMessages,
    diagnostics: {
      systemPrompt: layout.systemPrompt.map(({ name, text }) => ({
        name,
        chars: text.length,
      })),
      loaders: runs.map((run) => run.diagnostics),
      fragments,
    },
  };
}

function inFragment<T>(name: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new Error(`Fragment "${name}" failed`, { cause: error });
  }
}

export function promptHostEvents(prompt: PromptMessage[]): HostEvent[] {
  return prompt.flatMap((entry) =>
    entry.source === "fragment" ? entry.events : [],
  );
}

function fragmentEntries(
  output: FragmentMessage | FragmentMessage[] | FragmentWithEvents,
): FragmentWithEvents[] {
  if (Array.isArray(output)) {
    return output.map((message) => ({ message, events: [] }));
  }
  if ("events" in output) return [output];
  return [{ message: output, events: [] }];
}

function isSkip<TOutput>(output: TOutput | Skip): output is Skip {
  return (
    typeof output === "object" &&
    output !== null &&
    !Array.isArray(output) &&
    "skipped" in output
  );
}

async function runLoader(
  source: Loader<unknown>,
  values: LoadedValues,
  signal: AbortSignal,
): Promise<{ diagnostics: LoaderDiagnostics; error?: unknown }> {
  const started = performance.now();
  const { status, error } = await loadWithTimeout(source, values, signal);
  const ms = Math.round(performance.now() - started);
  return { diagnostics: { label: source.label, ms, status }, error };
}

async function loadWithTimeout(
  source: Loader<unknown>,
  values: LoadedValues,
  signal: AbortSignal,
): Promise<{ status: LoaderDiagnostics["status"]; error?: unknown }> {
  if (signal.aborted) {
    return { status: "timed_out" };
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopStep = () => {};
  const stopped = new Promise<"timed_out">((resolve) => {
    timer = setTimeout(() => {
      resolve("timed_out");
      controller.abort(new Error(`Loader "${source.label}" timed out`));
    }, source.timeoutMs);
    stopStep = () => {
      resolve("timed_out");
      controller.abort(signal.reason);
    };
    signal.addEventListener("abort", stopStep, { once: true });
  });
  try {
    const loaded = source
      .loadInto(values, controller.signal)
      .then((): "ok" => "ok");
    return { status: await Promise.race([loaded, stopped]) };
  } catch (error) {
    return controller.signal.aborted
      ? { status: "timed_out" }
      : { status: "failed", error };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stopStep);
  }
}
