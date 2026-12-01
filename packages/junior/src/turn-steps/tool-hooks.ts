// The host code that core runs around the tool calls of a core Turn step.
import { reviewToolActions, type ToolActionReview } from "@/chat/guardian/gate";
import { guardianSpanAttributes } from "@/chat/guardian/span-attributes";
import { capToolResult } from "@/chat/tool-support/result-cap";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import {
  isPiMissingToolResult,
  missingToolText,
  type ToolCallRoutes,
} from "@/chat/tool-support/missing-tool-result";
import type { EngineContext } from "@/core/engine-context";
import type { ToolCall } from "@earendil-works/pi-ai";
import type {
  BeforeCallResult,
  ToolExecutionHooks,
  ToolResult,
} from "@/core/tool";
import { checkTurnLimits, type TurnLimits } from "./limits";

/** The tool and input that a call runs, such as an `executeTool` target. */
export type PreparedCall = {
  toolName: string;
  tool: AnyToolDefinition;
  input: Record<string, unknown>;
};

/**
 * Builds the tool hooks of one step. A batch past the Turn's limits does not
 * run. Right before each call, `prepareCall` gives the tool and input that
 * it runs, or fails the call, and `review` decides them, as main reviews a
 * direct call. A rejected call does not run. Its rejection is saved in the
 * result, for the next step's review. The call's span gets the decision.
 */
export function turnToolHooks(options: {
  ctx: Pick<EngineContext, "executor">;
  limits: TurnLimits;
  turnId: string;
  review: ToolActionReview;
  /** Main's definition of each of the step's tools, by name. */
  tools: Map<string, AnyToolDefinition>;
  prepareCall(call: ToolCall, tool: AnyToolDefinition): Promise<PreparedCall>;
  /** Where each tool can be called, to explain a call to an unknown name. */
  routes: ToolCallRoutes;
  /** Where a cut result's full text goes. */
  workspace: Pick<SandboxWorkspace, "writeFiles">;
}): ToolExecutionHooks {
  return {
    async beforeBatch(calls) {
      return (
        (await checkTurnLimits(
          options.ctx,
          options.turnId,
          calls,
          options.limits,
        )) ?? new Map()
      );
    },
    async beforeCall(call, signal) {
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
      const review = (
        await reviewToolActions(
          [{ toolCallId: call.id, ...prepared }],
          options.review,
          signal,
        )
      ).get(call.id);
      if (!review) {
        return undefined;
      }
      const before: BeforeCallResult = {};
      if (!review.allowed) {
        before.result = errorResult(review.error);
      }
      const spanAttributes = guardianSpanAttributes(review);
      if (spanAttributes) {
        before.spanAttributes = spanAttributes;
      }
      return before;
    },
    afterCall: async (call, result) => ({
      result: await capToolResult(
        options.review.projectToolResult(
          call.id,
          explainMissingTool(call, result, options.routes),
        ),
        { toolCallId: call.id, workspace: options.workspace },
      ),
    }),
  };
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
