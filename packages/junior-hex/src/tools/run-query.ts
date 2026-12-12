import { definePluginTool, type PluginMcp } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { callHex, readThread, threadLink } from "../hex-thread.js";

// Hex's agent picks its output shape from the prompt.
const STRUCTURED_OUTPUT = "Return results in a structured list or table.";

// `get_thread` on a running thread waits about 20 seconds in Hex before it
// returns, so polls run back to back: 10 polls wait about 3 minutes.
const MAX_POLLS = 10;

const runQueryOutputSchema = z.object({
  status: z
    .enum(["complete", "error", "timeout"])
    .describe(
      "`complete`: Hex's agent answered. `error`: the thread failed, or Hex sent a reply this tool cannot read. `timeout`: the thread was still running when the tool stopped waiting.",
    ),
  thread_id: z
    .string()
    .optional()
    .describe("Absent when Hex's reply to a new thread had no thread link."),
  url: z.string().optional(),
  raw: z
    .string()
    .describe(
      "The thread's messages, oldest first. On `timeout`, why the tool stopped waiting. For a reply this tool cannot read, Hex's text.",
    ),
});

type RunQueryOutput = z.output<typeof runQueryOutputSchema>;

/**
 * Start a thread, or ask a follow-up in one. The id is absent when Hex's
 * reply to a new thread has no thread link; `text` is that reply.
 */
async function startThread(
  mcp: PluginMcp,
  prompt: string,
  threadId: string | undefined,
): Promise<{ id: string | undefined; text: string }> {
  const fullPrompt = `${prompt}\n\n${STRUCTURED_OUTPUT}`;
  if (threadId) {
    await callHex(mcp, "continue_thread", { id: threadId, prompt: fullPrompt });
    return { id: threadId, text: "" };
  }
  const text = (
    await callHex(mcp, "create_thread", { prompt: fullPrompt })
  ).join("\n\n");
  return { id: threadLink(text)?.id, text };
}

/**
 * Poll a thread until Hex's agent stops, `MAX_POLLS` runs out, or the host
 * ends this tool call's time.
 */
async function waitForThread(
  mcp: PluginMcp,
  threadId: string,
  signal: AbortSignal | undefined,
): Promise<RunQueryOutput> {
  let url: string | undefined;
  for (let poll = 0; poll < MAX_POLLS && !signal?.aborted; poll++) {
    // oxlint-disable-next-line no-await-in-loop -- each poll reads the status that the one before saw as running.
    const read = await readThread(mcp, threadId);
    url = read.url ?? url;
    if (read.status !== "running") {
      return { ...read, status: read.status, ...(url ? { url } : undefined) };
    }
  }
  return {
    status: "timeout",
    thread_id: threadId,
    ...(url ? { url } : undefined),
    raw: signal?.aborted
      ? "Hex query did not complete before this tool call ran out of time."
      : `Hex query did not complete after ${MAX_POLLS} polling attempts.`,
  };
}

/** Run a Hex thread and wait for its answer. */
export const hexRunQueryTool = definePluginTool({
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  description:
    "Ask Hex's Threads agent a data question, or a follow-up in an earlier thread, and wait up to about 3 minutes for its answer. Returns the thread status, ID, link, and messages.",
  // Hex threads are readable only by members of the Hex workspace.
  guardian: async (input) => ({
    target: input.thread_id
      ? `Hex thread ${input.thread_id}`
      : "new Hex thread",
    audience: "internal",
  }),
  inputSchema: z
    .object({
      prompt: z
        .string()
        .min(1)
        .describe(
          "The complete question or SQL for Hex's agent. The tool adds a request for a structured list or table.",
        ),
      thread_id: z
        .string()
        .min(1)
        .nullish()
        .describe(
          "ID of a thread that this tool started, to ask a follow-up in it. Hex cannot continue a thread started in the Hex app. Omit or null starts a new thread.",
        ),
    })
    .strict(),
  outputSchema: runQueryOutputSchema,
  async execute(input, options, ctx) {
    // Every Turn has an MCP manager, and the manifest declares wrapped tools.
    const mcp = ctx.mcp!;
    const started = await startThread(
      mcp,
      input.prompt,
      input.thread_id ?? undefined,
    );
    if (!started.id) {
      return { status: "error" as const, raw: started.text };
    }
    return await waitForThread(mcp, started.id, options.signal);
  },
});
