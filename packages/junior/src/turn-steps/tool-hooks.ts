// The host code that core runs around the tool calls of a core Turn step.
import type { AppContext } from "@/app/context-types";
import { recordToolExecutionStarted } from "@/chat/conversations/projection";
import { logException } from "@/chat/logging";
import { exclusiveToolName } from "@/chat/agent/exclusive-tools";
import { reviewToolActions, type ToolActionReview } from "@/chat/guardian/gate";
import { guardianSpanAttributes } from "@/chat/guardian/span-attributes";
import { capToolResult } from "@/chat/tool-support/result-cap";
import { projectTimedOutToolResult } from "@/chat/tool-support/timed-out-tool-result";
import { makeStructuredToolOutput } from "@/chat/tool-support/structured-result";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import {
  isPiMissingToolResult,
  missingToolText,
  type ToolCallRoutes,
} from "@/chat/tool-support/missing-tool-result";
import type { EngineContext } from "@/core/engine-context";
import { TurnFailedError } from "@/core/turn/failure";
import type { ToolCall } from "@earendil-works/pi-ai";
import type {
  BeforeCallResult,
  ToolExecutionHooks,
  ToolResult,
} from "@/core/tool";
import { isAnswerToolName } from "@/chat/turn-answer";
import * as z from "zod";
import {
  checkTurnLimits,
  failedAnswerPastLimit,
  type TurnLimits,
} from "./limits";

/** The tool and input that a call runs, such as an `executeTool` target. */
export type PreparedCall = {
  toolName: string;
  tool: AnyToolDefinition;
  input: Record<string, unknown>;
};

/**
 * Builds the tool hooks of one step. A batch past the Turn's limits does not
 * run. Before each call, `prepareCall` gives its tool and input, or fails it,
 * and `review` decides them. A rejected call does not run; its result keeps
 * the rejection for the next step's review. One whose review cannot run fails
 * the Turn. As on main, an answer tool's own result ends the Turn.
 */
export function turnToolHooks(options: {
  ctx: Pick<EngineContext, "executor">;
  limits: TurnLimits;
  turnId: string;
  /** The Turn must end with an answer tool, as main's gated Turns do. */
  gated: boolean;
  review: ToolActionReview;
  /** Main's definition of each of the step's tools, by name. */
  tools: Map<string, AnyToolDefinition>;
  prepareCall(call: ToolCall, tool: AnyToolDefinition): Promise<PreparedCall>;
  /** Where each tool can be called, to explain a call to an unknown name. */
  routes: ToolCallRoutes;
  /** Where a cut result's full text goes. */
  workspace: Pick<SandboxWorkspace, "writeFiles">;
  /** Records that a call starts, as main does before it prepares one. */
  recordStart(call: ToolCall): Promise<void>;
}): ToolExecutionHooks {
  let answerCallsPastLimit = new Set<string>();
  let batchResults = new Map<string, ToolResult>();
  return {
    async beforeBatch(calls) {
      // As on main, an exclusive tool, such as `reply`, runs only alone. A
      // message that mixes one with other calls runs none of them, with
      // main's reason.
      const exclusive = exclusiveToolName(calls);
      if (exclusive && calls.length > 1) {
        const reason = errorResult(
          `${exclusive} must be the only tool call in its assistant message; reissue it alone`,
        );
        batchResults = new Map(calls.map((call) => [call.id, reason]));
        return batchResults;
      }
      const checked = await checkTurnLimits(
        options.ctx,
        { turnId: options.turnId, gated: options.gated },
        calls,
        options.limits,
      );
      answerCallsPastLimit = checked.answerCallsPastLimit;
      batchResults = checked.results;
      return batchResults;
    },
    async beforeCall(call, signal) {
      await options.recordStart(call);
      const tool = options.tools.get(call.name);
      if (!tool) {
        throw new Error(`Tool ${call.name} has no definition`);
      }
      let prepared: PreparedCall;
      try {
        prepared = await options.prepareCall(call, tool);
      } catch (error) {
        return { result: errorResult(error) };
      }
      const before = dispatchedCallSpan(call, prepared);
      let reviews;
      try {
        reviews = await reviewToolActions(
          [{ toolCallId: call.id, ...prepared }],
          options.review,
          signal,
        );
      } catch (error) {
        if (!(error instanceof TurnFailedError)) throw error;
        return { ...before, result: preemptedResult(prepared.toolName, error) };
      }
      const review = reviews.get(call.id);
      if (!review) {
        return before;
      }
      if (!review.allowed) {
        before.result = errorResult(review.error);
      }
      const spanAttributes = guardianSpanAttributes(review);
      if (spanAttributes) {
        before.spanAttributes = { ...before.spanAttributes, ...spanAttributes };
      }
      return before;
    },
    async afterCall({ call, result, timedOut, rejected }) {
      // Main writes each call's start before its checks run, so a call that
      // `beforeBatch` replaced or core's checks refused starts too, in
      // message order. A call after a wait gets core's result instead and no
      // start, as on main.
      if (batchResults.get(call.id) === result || rejected) {
        await options.recordStart(call);
      }
      const source = timedOut ? timedOutResult() : result;
      const explained = explainMissingTool(call, source, options.routes);
      const projected = options.review.projectToolResult(call.id, explained);
      const capped = await capToolResult(projected, {
        toolCallId: call.id,
        workspace: options.workspace,
      });
      if (!isAnswerToolName(call.name)) {
        return { result: capped };
      }
      // Main's rule: the answer tool's own result, with no review override.
      if (!result.isError && projected === result) {
        return { result: { ...capped, endsTurn: true } };
      }
      return {
        result:
          result.isError && answerCallsPastLimit.has(call.id)
            ? await failedAnswerPastLimit(options.ctx, options.turnId, capped)
            : capped,
      };
    },
  };
}

// As main, the span of an `executeTool` call names the catalog tool that it
// runs, and the dispatcher apart.
function dispatchedCallSpan(
  call: ToolCall,
  prepared: PreparedCall,
): BeforeCallResult {
  if (call.name === prepared.toolName) {
    return {};
  }
  return {
    spanAttributes: {
      "gen_ai.tool.dispatcher.name": call.name,
      "gen_ai.tool.name": prepared.toolName,
      "gen_ai.tool.description": prepared.tool.description,
    },
  };
}

// As main tells the model of a call that the time limit cut off: only that
// it timed out, not as an error (`chat/agent/index.ts:1288-1296`).
function timedOutResult(): ToolResult {
  const projected = projectTimedOutToolResult({
    content: [],
    details: { aborted: true },
  })!;
  return {
    content: projected.content!,
    details: z.json().parse(projected.details),
    isError: false,
  };
}

/**
 * Writes main's start event of a core Turn's call, once per Turn and call, so
 * a retried step does not write it again. As on main, a failed write only
 * logs, and the call runs.
 */
export async function recordToolStart(
  app: Pick<AppContext, "stores">,
  turn: { conversationId: string; turnId: string },
  call: Pick<ToolCall, "id" | "name">,
): Promise<void> {
  try {
    await recordToolExecutionStarted(app, {
      conversationId: turn.conversationId,
      idempotencyKey: `tool_execution_started:${turn.turnId}:${call.id}`,
      toolCallId: call.id,
      toolName: call.name,
    });
  } catch (error) {
    logException(error, "agent.turn.session_log_append.failed", {
      "gen_ai.tool.name": call.name,
    });
  }
}

// As on main, a call to a name outside the tool list says what to call.
function explainMissingTool(
  call: ToolCall,
  result: ToolResult,
  routes: ToolCallRoutes,
): ToolResult {
  const missing =
    !routes.modelToolNames.has(call.name) &&
    isPiMissingToolResult({
      content: result.content,
      isError: result.isError === true,
      toolName: call.name,
    });
  return missing
    ? errorResult(new Error(missingToolText(call.name, routes)))
    : result;
}

// Main aborts its run when a review cannot run, and the call reports that
// the host preempted it (pi-tool-adapter.ts). Its target is the tool that the
// call runs, such as an `executeTool` call's catalog tool.
function preemptedResult(target: string, failed: TurnFailedError): ToolResult {
  return {
    ...makeStructuredToolOutput({ aborted: true, target }),
    isError: false,
    failsTurn: { reason: failed.message, failure: failed.failure },
  };
}

function errorResult(error: unknown): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: error instanceof Error ? error.message : String(error),
      },
    ],
    isError: true,
  };
}
