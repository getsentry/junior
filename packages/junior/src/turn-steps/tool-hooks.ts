// The host code that core runs around the tool calls of a core Turn step.
import { reviewToolActions, type ToolActionReview } from "@/chat/guardian/gate";
import { capToolResult } from "@/chat/tool-support/result-cap";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { EngineContext } from "@/core/engine-context";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { ToolExecutionHooks, ToolResult } from "@/core/tool";
import { checkTurnLimits, type TurnLimits } from "./limits";

/**
 * Builds the tool hooks of one step. A batch past the Turn's limits does not
 * run. `prepareCall` gives each call's input after main's plugin hooks, or
 * fails the call. `review` decides that input, and a rejected call does not
 * run. Its rejection is saved in the result, for the next step's review.
 */
export function turnToolHooks(options: {
  ctx: Pick<EngineContext, "executor">;
  limits: TurnLimits;
  turnId: string;
  review: ToolActionReview;
  /** Main's definition of each of the step's tools, by name. */
  tools: Map<string, AnyToolDefinition>;
  prepareCall(
    call: ToolCall,
    tool: AnyToolDefinition,
  ): Promise<Record<string, unknown>>;
  /** Where a cut result's full text goes. */
  workspace: Pick<SandboxWorkspace, "writeFiles">;
}): ToolExecutionHooks {
  return {
    async beforeBatch(calls, signal) {
      const limited = await checkTurnLimits(
        options.ctx,
        options.turnId,
        calls,
        options.limits,
      );
      if (limited) {
        return { results: limited };
      }
      // Each call alone, as main reviews a direct call. One batch of more than
      // MAX_TOOL_ACTION_BATCH would also reject the calls that need no review.
      const results = await Promise.all(
        // oxlint-disable-next-line junior/bounded-fan-out -- One review per call of one model message.
        calls.map(async (call) => {
          const tool = options.tools.get(call.name);
          if (!tool) {
            throw new Error(`Tool ${call.name} has no definition`);
          }
          let input: Record<string, unknown>;
          try {
            input = await options.prepareCall(call, tool);
          } catch (error) {
            return [call.id, errorResult(error)] as const;
          }
          const action = {
            toolCallId: call.id,
            toolName: call.name,
            tool,
            input,
          };
          const review = (
            await reviewToolActions([action], options.review, signal)
          ).get(call.id);
          return [
            call.id,
            review && !review.allowed ? errorResult(review.error) : undefined,
          ] as const;
        }),
      );
      return {
        results: new Map(
          results.flatMap(([callId, result]): [string, ToolResult][] =>
            result ? [[callId, result]] : [],
          ),
        ),
      };
    },
    afterCall: async (call, result) => ({
      result: await capToolResult(
        options.review.projectToolResult(call.id, result),
        { toolCallId: call.id, workspace: options.workspace },
      ),
    }),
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
