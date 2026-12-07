// Builds the prompt of one model request from the host's layout. Core calls it
// for each step that sends a model request. It runs the `enabled` checks,
// then each needed loader once, then each fragment's `format`, and puts the
// outputs in layout order. The step gets the Turn's tools and model settings
// separately.
import type { Message, UserMessage } from "@earendil-works/pi-ai";
import type { MessageProvenance } from "@/core/history/items";
import type { HostEvent } from "@/core/history/write";
import { mapBounded } from "@/core/fan-out";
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

/**
 * One new message of a prompt, and where it came from: a message fragment,
 * with the host events to store beside it, or an unread input that the
 * `inputs()` fragment formatted.
 */
export type PromptMessage =
  | {
      source: "fragment";
      fragment: string;
      message: Message;
      events: HostEvent[];
    }
  | {
      source: "input";
      /** The inputs that the message reads, oldest first. */
      inputIds: readonly [string, ...string[]];
      message: UserMessage;
      provenance: MessageProvenance;
    };

/**
 * Builds the prompt for one step. A required loader that fails or times out
 * throws an error that names it. An optional one gives `undefined` to its
 * fragments. A fragment whose `enabled` or `format` throws gives an error
 * that names it. When `signal` aborts, each load's signal aborts too, and
 * this throws the abort reason. `newMessages` are the new messages in layout
 * order, which go after `ctx.history` in `messages`. System messages before
 * the first reply fold into `systemPrompt`. Core sets message timestamps: an
 * input's send time, or the step's time for a fragment message.
 */
export async function assemblePrompt(
  layout: PromptLayout,
  ctx: PromptBuildContext,
  { signal }: { signal: AbortSignal },
): Promise<{
  /** The layout's system prompt, before the fold. */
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
  // The step stopped, so the loads that it stopped do not count as failures.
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

  // One time for the step, so every fragment message of a prompt shares it.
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

/** Runs a fragment's own code, and names the fragment when it throws. */
function inFragment<T>(name: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new Error(`Fragment "${name}" failed`, { cause: error });
  }
}

/** The host events that a prompt's fragments store with their messages. */
export function promptHostEvents(prompt: PromptMessage[]): HostEvent[] {
  return prompt.flatMap((entry) =>
    entry.source === "fragment" ? entry.events : [],
  );
}

// A fragment gives a message, several messages, or one message with events.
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

/** Loads one loader's value for a prompt, and times the load. */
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

/**
 * Runs one load, and aborts its signal and stops waiting after its timeout
 * or when the step's `signal` aborts.
 */
async function loadWithTimeout(
  source: Loader<unknown>,
  values: LoadedValues,
  signal: AbortSignal,
): Promise<{ status: LoaderDiagnostics["status"]; error?: unknown }> {
  // A load that waited for a fan-out slot does not start after the step
  // stopped. assemblePrompt throws the abort reason and reads no status.
  if (signal.aborted) {
    return { status: "timed_out" };
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopStep = () => {};
  // A stopped step reads no status: assemblePrompt throws the abort reason.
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
    // A load that stops when its signal aborts rejects after the timeout.
    return controller.signal.aborted
      ? { status: "timed_out" }
      : { status: "failed", error };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stopStep);
  }
}
