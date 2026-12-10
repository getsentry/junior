import {
  definePluginTool,
  PluginToolInputError,
  type PluginMcp,
  type PluginMcpContent,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

// Hex's agent picks its output shape from the prompt. A table or list is
// what callers match their pattern against.
const STRUCTURED_OUTPUT = "Return results in a structured list or table.";

// `get_thread` on a running thread waits about 20 seconds in Hex before it
// returns, so polls run back to back: 10 polls wait about 3 minutes.
const MAX_POLLS = 10;

// Hex reports a thread in text only. The first `get_thread` text part says
// `Status: RUNNING`, `IDLE`, or `ERROR` and links the thread; the rest are the
// thread's messages. `create_thread` text links the new thread.
const STATUS = /Status: (\w+)/;
const URLS = /https:\/\/[^\s()[\]]*[\w/]/g;

const runQueryOutputSchema = z.object({
  status: z
    .enum(["complete", "error", "timeout"])
    .describe(
      "`complete`: Hex's agent answered. `error`: the thread failed. `timeout`: the thread was still running when the tool stopped waiting.",
    ),
  thread_id: z.string(),
  url: z.string().optional(),
  raw: z
    .string()
    .describe(
      "The thread's messages, oldest first. On `timeout`, why the tool stopped waiting.",
    ),
});

type RunQueryOutput = z.output<typeof runQueryOutputSchema>;

/** The first `.../thread/<id>` link in Hex's text, without its query. */
function threadLink(text: string): { id: string; url: string } | undefined {
  for (const [match] of text.matchAll(URLS)) {
    if (!URL.canParse(match)) continue;
    const url = new URL(match);
    const segments = url.pathname.split("/");
    const id = segments.at(-1);
    if (segments.at(-2) === "thread" && id) {
      return { id, url: `${url.origin}${url.pathname}` };
    }
  }
  return undefined;
}

/** Call one Hex thread tool and return its text parts. */
async function callHex(
  mcp: PluginMcp,
  name: string,
  args: Record<string, unknown>,
): Promise<string[]> {
  const result = await mcp.callTool({ name, arguments: args });
  if (result.status === "authorization_pending") {
    throw new PluginToolInputError(
      "Hex sign-in is pending. Call this tool again after the person connects Hex.",
      { reason: "authorization_pending" },
    );
  }
  if (result.status === "error") {
    throw new PluginToolInputError(`Hex ${name} failed: ${result.message}`, {
      reason: "hex_tool_error",
    });
  }
  return result.content.flatMap((part: PluginMcpContent) =>
    part.type === "text" ? [part.text] : [],
  );
}

/** Start a thread, or ask a follow-up in one, and return its id. */
async function startThread(
  mcp: PluginMcp,
  prompt: string,
  threadId: string | undefined,
): Promise<string> {
  const fullPrompt = `${prompt}\n\n${STRUCTURED_OUTPUT}`;
  if (threadId) {
    await callHex(mcp, "continue_thread", { id: threadId, prompt: fullPrompt });
    return threadId;
  }
  const text = await callHex(mcp, "create_thread", { prompt: fullPrompt });
  const id = threadLink(text.join("\n"))?.id;
  if (!id) {
    throw new Error("Hex create_thread returned no thread link.");
  }
  return id;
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
  let raw = "";
  for (let poll = 0; poll < MAX_POLLS && !signal?.aborted; poll++) {
    // oxlint-disable-next-line no-await-in-loop -- each poll reads the status that the one before saw as running.
    const [header = "", ...messages] = await callHex(mcp, "get_thread", {
      id: threadId,
    });
    const status = STATUS.exec(header)?.[1];
    if (!status) {
      throw new Error("Hex get_thread returned no thread status.");
    }
    url = threadLink(header)?.url ?? url;
    raw = messages.join("\n\n");
    if (status === "IDLE" || status === "ERROR") {
      return {
        status: status === "IDLE" ? "complete" : "error",
        thread_id: threadId,
        ...(url ? { url } : undefined),
        raw,
      };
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
          "ID of an earlier thread from this tool, to ask a follow-up in it. Omit or null starts a new thread.",
        ),
    })
    .strict(),
  outputSchema: runQueryOutputSchema,
  async execute(input, options, ctx) {
    if (!ctx.mcp) {
      throw new Error("Hex MCP is not available to the Hex plugin.");
    }
    const threadId = await startThread(
      ctx.mcp,
      input.prompt,
      input.thread_id ?? undefined,
    );
    return await waitForThread(ctx.mcp, threadId, options.signal);
  },
});
