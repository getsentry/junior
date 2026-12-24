import * as z from "zod";
import {
  CODE_MODE_SCRIPT_TIMEOUT_MS,
  runCodeModeScript,
  type CodeModeToolOptions,
} from "@/chat/codemode/bridge";
import {
  CODE_MODE_CALL_STATUS_TEXT,
  type CodeModeCall,
  type CodeModeResult,
} from "@/chat/tool-runtime/codemode-result";
import { MAX_TOOL_ACTION_BATCH } from "@/chat/guardian/gate";
import { renderToolResultNudge } from "@/chat/plugin-hooks/after-tool-hooks";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";

const DESCRIPTION = [
  "Run a JavaScript script that calls other tools, and get back only what the script returns or prints. Use it when several calls need no judgment from you between them, such as the same lookup for many items, results you only filter, count, or combine, or independent calls to different tools. Call a tool directly when one call is enough or when you must read a result to decide the next call.",
  "",
  "- `await tools.<name>(args)` runs one tool through the normal tool path, including action review. It resolves to the tool result, and rejects with an Error when the call fails or action review rejects it.",
  "- Arguments and results must be JSON-serializable.",
  "- Run calls at the same time (`Promise.all`) only when they do not depend on each other. Await a call before a call that needs its result. Run calls that change the same thing one after another.",
  "- Only the return value and the output of `text(value)` and `console.log(...)` come back to you. Return or print what you need.",
  `- The script has ${CODE_MODE_SCRIPT_TIMEOUT_MS / 1000} seconds, including its tool calls.`,
  `- Start at most ${MAX_TOOL_ACTION_BATCH} calls before the script awaits. A larger batch fails, and none of its calls run.`,
  "- The result lists each tool call and its status. When action review rejects a call, do what its instructions say, such as ask the user, before you try it again.",
  "- `<script-tools>` in the system prompt lists the tools that a script can call.",
].join("\n");

function renderCall(call: CodeModeCall, index: number): string {
  const line = `${index + 1}. ${call.toolName}: ${CODE_MODE_CALL_STATUS_TEXT[call.status]}`;
  const notes = [
    ...(call.error ? [call.error] : []),
    ...(call.nudges ?? []).map(renderToolResultNudge),
  ];
  return [
    line,
    ...notes.map((note) => `   ${note.replace(/\n/g, "\n   ")}`),
  ].join("\n");
}

function renderValue(result: CodeModeResult): string | undefined {
  if (result.value === undefined) {
    return undefined;
  }
  return typeof result.value === "string"
    ? result.value
    : JSON.stringify(result.value);
}

function renderResult(result: CodeModeResult): string {
  const value = renderValue(result);
  const rejected = result.calls.filter((call) => call.status === "rejected");
  return [
    result.ok
      ? "Script completed."
      : `Script failed (${result.error?.kind ?? "script"}).`,
    ...(result.calls.length > 0
      ? [
          `Tool calls (${result.calls.length}):`,
          ...result.calls.map(renderCall),
        ]
      : []),
    ...(rejected.length > 0
      ? [
          `Action review rejected ${rejected.length} of these calls. Follow the instructions of each rejected call.`,
        ]
      : []),
    ...(result.error ? ["Error:", result.error.message] : []),
    ...(result.output ? ["Output:", result.output] : []),
    ...(value !== undefined ? ["Return value:", value] : []),
  ].join("\n");
}

/** @runBuilt codemode */
export function createCodeModeTool(options: CodeModeToolOptions) {
  const {
    countToolCall,
    maxToolCallsPerTurn,
    modelOnlyTools,
    pipeline,
    scriptTools,
  } = options;
  return zodTool({
    annotations: {
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description: DESCRIPTION,
    executionMode: "sequential",
    exposure: "modelOnly",
    inputSchema: z
      .object({
        code: z
          .string()
          .min(1)
          .describe(
            "JavaScript source: the body of an async function, so top-level `await` and `return` work. Raw code, not JSON and not in a code fence. It runs in a QuickJS VM with no Node, file system, network, or timers.",
          ),
      })
      .strict(),
    outputSchema: juniorToolOutputSchema,
    execute: async ({ code }, { signal, toolCallId }) => {
      if (!toolCallId) {
        throw new Error("codemode requires a tool call id.");
      }
      const result = await runCodeModeScript({
        countToolCall,
        maxToolCallsPerTurn,
        modelOnlyTools,
        pipeline,
        signal,
        source: code,
        toolCallId,
        tools: scriptTools,
      });
      return {
        content: [{ type: "text", text: renderResult(result) }],
        details: result,
      };
    },
  });
}
