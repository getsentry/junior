// The host code that core runs around the tool calls of a core Turn step.
import { reviewToolActions, type ToolActionReview } from "@/chat/guardian/gate";
import { capToolResult } from "@/chat/tool-support/result-cap";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { EngineContext } from "@/core/engine-context";
import type { ToolExecutionHooks, ToolResult } from "@/core/tool";
import { checkTurnLimits, type TurnLimits } from "./limits";

/**
 * Builds the tool hooks of one step. A batch past the Turn's limits does not
 * run. `review` decides each call that needs review, and a rejected call does
 * not run. Its rejection goes into the call's saved result, so the next
 * step's review restores it.
 */
export function turnToolHooks(options: {
  ctx: Pick<EngineContext, "executor">;
  limits: TurnLimits;
  turnId: string;
  review: ToolActionReview;
  /** Main's definition of each of the step's tools, by name. */
  tools: Map<string, AnyToolDefinition>;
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
        return limited;
      }
      // Each call alone, as main reviews a direct call. One batch of more than
      // MAX_TOOL_ACTION_BATCH would also reject the calls that need no review.
      const reviews = await Promise.all(
        // oxlint-disable-next-line junior/bounded-fan-out -- One review per call of one model message.
        calls.map(async (call) => {
          const tool = options.tools.get(call.name);
          if (!tool) {
            throw new Error(`Tool ${call.name} has no definition`);
          }
          const action = {
            toolCallId: call.id,
            toolName: call.name,
            tool,
            input: call.arguments,
          };
          const results = await reviewToolActions(
            [action],
            options.review,
            signal,
          );
          return [call.id, results.get(call.id)] as const;
        }),
      );
      return new Map(
        reviews.flatMap(([callId, review]): [string, ToolResult][] =>
          review && !review.allowed
            ? [
                [
                  callId,
                  {
                    content: [{ type: "text", text: review.error.message }],
                    isError: true,
                  },
                ],
              ]
            : [],
        ),
      );
    },
    afterCall: (call, result) =>
      capToolResult(options.review.projectToolResult(call.id, result), {
        toolCallId: call.id,
        workspace: options.workspace,
      }),
  };
}
