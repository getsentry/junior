import type { ToolCall } from "@earendil-works/pi-ai";
import * as z from "zod";
import { CODEMODE_TOOL_NAME } from "@/chat/tool-runtime/codemode-result";
import { ToolActionRejectedError } from "@/chat/guardian/errors";
import {
  reviewToolActions,
  type ToolActionReview,
  type ToolActionReviewResult,
} from "@/chat/guardian/gate";
import { getToolActionRejectionMarker } from "@/chat/guardian/history";
import { guardianSpanAttributes } from "@/chat/guardian/span-attributes";
import type { ToolResultNudge } from "@/chat/tool-runtime/tool-result-nudge";
import { prepareCatalogToolCall } from "@/chat/tool-runtime/catalog-tool-call";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { normalizeToolResult } from "@/chat/tool-support/normalize-result";
import type {
  ScriptToolCall,
  ScriptToolCallOutcome,
  ScriptToolPipeline,
} from "@/chat/tool-runtime/script-tool-call";
import { toolErrorSpanAttributes } from "@/chat/tool-runtime/tool-error-handler";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolDefinition, ToolResult } from "@/core/tool";
import { withSpan } from "@/turn-records/tracer";
import { TurnFailedError } from "@/core/turn/failure";
import type { PreparedCall } from "./tool-hooks";

export type StepToolRun = {
  returned: ToolResult;
  result: ReturnType<typeof normalizeToolResult>;
  nudges: ToolResultNudge[];
};

export class ScriptCallWait extends Error {
  readonly result: ToolResult;
  readonly charged: number;

  constructor(result: ToolResult, charged = 0) {
    super("A script call waits for the person to sign in");
    this.result = result;
    this.charged = charged;
  }
}

export type ScriptCallObserver = (
  call: ToolCall,
  result: ToolResult,
) => Promise<void>;

const scriptInputSchema = z.record(z.string(), z.json());

export function scriptPipeline(options: {
  review: ToolActionReview;
  runnable: ReadonlyMap<string, ToolDefinition>;
  prepareCall(call: ToolCall, tool: AnyToolDefinition): Promise<PreparedCall>;
  takeRun(callId: string): StepToolRun | undefined;
  deadlineAtMs: number;
  afterScriptCall: ScriptCallObserver;
}): ScriptToolPipeline {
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
          if (outcome.status === "error") {
            span.setAttributes(toolErrorSpanAttributes(outcome.error));
          }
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
      if (!(review.error instanceof ToolActionRejectedError)) {
        throw review.error;
      }
      await observe(errorResult(review.error));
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
    throw new Error(
      returned.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n"),
    );
  } catch (error) {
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
