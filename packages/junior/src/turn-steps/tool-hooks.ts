import type { ThreadsContext } from "@/threads/context";
import { recordToolExecutionStarted } from "@/threads/projection";
import { logException } from "@/chat/logging";
import { exclusiveToolName } from "@/chat/agent/exclusive-tools";
import { reviewToolActions, type ToolActionReview } from "@/chat/guardian/gate";
import { guardianSpanAttributes } from "@/chat/guardian/span-attributes";
import { toolInvocation } from "@/chat/tool-runtime/catalog-tool-call";
import { capToolResult } from "@/chat/tool-runtime/result-cap";
import { toolErrorSpanAttributes } from "@/chat/tool-runtime/tool-error-handler";
import { projectTimedOutToolResult } from "@/chat/tool-support/timed-out-tool-result";
import { makeStructuredToolOutput } from "@/chat/tool-support/structured-result";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import {
  isPiMissingToolResult,
  missingToolText,
  type ToolCallRoutes,
} from "@/chat/tool-runtime/missing-tool-result";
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

export type PreparedCall = {
  toolName: string;
  tool: AnyToolDefinition;
  input: Record<string, unknown>;
};

export function turnToolHooks(options: {
  ctx: Pick<EngineContext, "executor">;
  limits: TurnLimits;
  turnId: string;
  gated: boolean;
  review: ToolActionReview;
  tools: Map<string, AnyToolDefinition>;
  prepareCall(call: ToolCall, tool: AnyToolDefinition): Promise<PreparedCall>;
  routes: ToolCallRoutes;
  workspace: Pick<SandboxWorkspace, "writeFiles">;
  recordStart(call: ToolCall): Promise<void>;
}): ToolExecutionHooks {
  let answerCallsPastLimit = new Set<string>();
  let batchResults = new Map<string, ToolResult>();
  return {
    async beforeBatch(calls) {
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
        return {
          result: errorResult(error),
          spanAttributes: toolErrorSpanAttributes(error),
        };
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
        return { ...before, result: preemptedResult(call, error) };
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

export async function recordToolStart(
  app: Pick<ThreadsContext, "stores">,
  turn: { threadId: string; turnId: string },
  call: Pick<ToolCall, "id" | "name">,
): Promise<void> {
  try {
    await recordToolExecutionStarted(app, {
      threadId: turn.threadId,
      idempotencyKey: `tool_execution_started:${turn.turnId}:${call.id}`,
      toolCallId: call.id,
      toolName: call.name,
      turnId: turn.turnId,
    });
  } catch (error) {
    logException(error, "agent.turn.session_log_append.failed", {
      "gen_ai.tool.name": call.name,
    });
  }
}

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

function preemptedResult(call: ToolCall, failed: TurnFailedError): ToolResult {
  const { toolName: target } = toolInvocation(call.name, call.arguments);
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
