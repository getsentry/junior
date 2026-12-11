// The pipeline that main's Code Mode bridge runs a core Turn's script calls
// on. Each call takes main's catalog argument check, the step's
// `prepareCall`, the script's batch review, then the step's own tool, with
// its auth gate. A call that makes the Turn wait for sign-in stops the
// script, as main's authorization pause does.
import type { ToolCall } from "@earendil-works/pi-ai";
import * as z from "zod";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import {
  reviewToolActions,
  ToolActionRejectedError,
  type ToolActionReview,
  type ToolActionReviewResult,
} from "@/chat/guardian/gate";
import { getToolActionRejectionMarker } from "@/chat/guardian/history";
import { guardianSpanAttributes } from "@/chat/guardian/span-attributes";
import type { ToolResultNudge } from "@/chat/plugins/after-tool-hooks";
import { prepareCatalogToolCall } from "@/chat/tool-support/catalog-tool-call";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { normalizeToolResult } from "@/chat/tool-support/normalize-result";
import type {
  ScriptToolCall,
  ScriptToolCallOutcome,
  ToolPipeline,
} from "@/chat/tool-support/pi-tool-adapter";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolDefinition, ToolResult } from "@/core/tool";
import { withSpan } from "./tracer";
import { TurnFailedError } from "@/core/turn/failure";
import type { PreparedCall } from "./tool-hooks";

/**
 * What a step tool's run gave: the result that it returned, its result
 * before plugin notes, and the notes. A script reads the result without the
 * notes, and the notes go to the `codemode` result, as on main.
 */
export type StepToolRun = {
  returned: ToolResult;
  result: ReturnType<typeof normalizeToolResult>;
  nudges: ToolResultNudge[];
};

/**
 * Stops a script whose call makes the Turn wait, with that call's result and
 * the tool calls that the script charged before it stopped.
 */
export class ScriptCallWait extends Error {
  readonly result: ToolResult;
  readonly charged: number;

  constructor(result: ToolResult, charged = 0) {
    super("A script call waits for the person to sign in");
    this.result = result;
    this.charged = charged;
  }
}

/**
 * Sees each script call that passed `prepareCall`, with its result, as
 * `afterCall` sees the step's own calls, so the host can act on calls that
 * no model reply holds. A rejected or failed call gets an error result. It
 * must not throw.
 */
export type ScriptCallObserver = (
  call: ToolCall,
  result: ToolResult,
) => Promise<void>;

// A script's input went through a JSON round trip.
const scriptInputSchema = z.record(z.string(), z.json());

/** Builds the pipeline of one `codemode` call of a step. */
export function scriptPipeline(options: {
  review: ToolActionReview;
  /** The step's tools, by name. */
  runnable: ReadonlyMap<string, ToolDefinition>;
  prepareCall(call: ToolCall, tool: AnyToolDefinition): Promise<PreparedCall>;
  /** The run of a step tool call, once it returned. */
  takeRun(callId: string): StepToolRun | undefined;
  /** The `codemode` call's deadline, which its script calls share. */
  deadlineAtMs: number;
  afterScriptCall: ScriptCallObserver;
}): Pick<ToolPipeline, "callFromScript" | "reviewScriptCalls"> {
  return {
    reviewScriptCalls: (actions, signal) =>
      reviewToolActions(actions, options.review, signal),
    callFromScript: (call) =>
      withSpan(
        "gen_ai.execute_tool",
        {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": call.toolName,
          "gen_ai.tool.call.id": call.toolCallId,
          "gen_ai.tool.description": call.tool.description,
          "gen_ai.tool.type": "function",
          "gen_ai.tool.dispatcher.name": CODEMODE_TOOL_NAME,
        },
        async (span) => {
          const outcome = await runScriptCall(options, call, (review) => {
            const attributes = guardianSpanAttributes(review);
            if (attributes) span.setAttributes(attributes);
          });
          span.setAttribute("app.tool_call.outcome", outcome.status);
          return outcome;
        },
        { spanName: `execute_tool ${call.toolName}` },
      ),
  };
}

function errorResult(error: unknown): ToolResult {
  const text = error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text", text }], isError: true };
}

async function runScriptCall(
  options: Parameters<typeof scriptPipeline>[0],
  call: ScriptToolCall,
  onReview: (review: ToolActionReviewResult) => void,
): Promise<ScriptToolCallOutcome> {
  const { signal, tool, toolCallId, toolName } = call;
  // As main's `tool_started`, each call that passed `prepareCall` reaches
  // the host once, whatever its outcome.
  let unobserved: ToolCall | undefined;
  const observe = async (result: ToolResult) => {
    const observed = unobserved;
    unobserved = undefined;
    if (observed) await options.afterScriptCall(observed, result);
  };
  try {
    const input = scriptInputSchema.safeParse(call.input ?? {});
    if (!input.success) {
      throw new ToolInputError(
        `${CODEMODE_TOOL_NAME} arguments for ${toolName} must be an object.`,
      );
    }
    const { arguments: params } = prepareCatalogToolCall(
      { arguments: input.data, definition: tool, toolName },
      CODEMODE_TOOL_NAME,
    );
    const args = scriptInputSchema.parse(params);
    const scriptCall: ToolCall = {
      type: "toolCall",
      id: toolCallId,
      name: toolName,
      arguments: args,
    };
    const prepared = await options.prepareCall(scriptCall, tool);
    unobserved = scriptCall;
    const review = await call.review({ toolCallId, ...prepared });
    onReview(review);
    if (!review.allowed) {
      // As on main, a review that failed, not rejected, fails the call.
      if (!(review.error instanceof ToolActionRejectedError)) {
        throw review.error;
      }
      await observe(errorResult(review.error));
      // Take the gate's marker now, so the script result can carry it.
      const projected = options.review.projectToolResult(toolCallId, {
        details: {},
        isError: true,
      });
      return {
        status: "rejected",
        error: review.error,
        marker: getToolActionRejectionMarker(projected),
      };
    }
    const step = options.runnable.get(prepared.toolName);
    if (!step) throw new Error(`Tool ${prepared.toolName} has no step tool`);
    const returned = await step.execute(args, {
      callId: toolCallId,
      signal,
      deadlineAtMs: options.deadlineAtMs,
    });
    await observe(returned);
    if (returned.waits) throw new ScriptCallWait(returned);
    const run = options.takeRun(toolCallId);
    if (run?.returned === returned) {
      return { status: "ok", result: run.result, nudges: run.nudges };
    }
    // The auth gate replaced the result of a call that needs a sign-in.
    throw new Error(
      returned.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n"),
    );
  } catch (error) {
    // As on main, a call's failure is the script's to handle, and only a
    // wait stops the script. A failed Turn ends the step, as main's fatal
    // review error aborts its Run.
    if (error instanceof ScriptCallWait || error instanceof TurnFailedError) {
      throw error;
    }
    await observe(errorResult(error));
    if (signal.aborted) return { status: "preempted" };
    return {
      status: "error",
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}
