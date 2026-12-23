import type { ToolActionRejectedError } from "@/chat/guardian/errors";
import type { ToolAction, ToolActionReviewResult } from "@/chat/guardian/gate";
import type { ToolActionRejectionMarker } from "@/chat/guardian/history";
import type { ToolResultNudge } from "@/chat/tool-runtime/tool-result-nudge";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { normalizeToolResult } from "@/chat/tool-support/normalize-result";

export interface ScriptToolCall {
  toolCallId: string;
  toolName: string;
  tool: AnyToolDefinition;
  input: unknown;
  signal: AbortSignal;
  review(action: ToolAction): Promise<ToolActionReviewResult>;
}

export type ScriptToolCallOutcome =
  | {
      status: "ok";
      result: ReturnType<typeof normalizeToolResult>;
      nudges: ToolResultNudge[];
    }
  | { status: "preempted" }
  | {
      status: "rejected";
      error: ToolActionRejectedError;
      marker?: ToolActionRejectionMarker | undefined;
    }
  | { status: "error"; error: Error };

export interface ScriptToolPipeline {
  reviewScriptCalls(
    actions: readonly ToolAction[],
    signal: AbortSignal | undefined,
  ): Promise<Map<string, ToolActionReviewResult>>;
  callFromScript(call: ScriptToolCall): Promise<ScriptToolCallOutcome>;
}
