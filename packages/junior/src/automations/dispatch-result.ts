import type { AgentRunResult } from "@/chat/services/turn-result";
import type { BlockedReport } from "@/chat/child-agents/blocked-report";

export type RunDispatch =
  | { declaresResult?: boolean; outcomes?: readonly unknown[] | undefined }
  | undefined;

export function finishedRunReply(
  result: Pick<AgentRunResult, "reply" | "lead" | "diagnostics" | "text">,
  dispatch: RunDispatch,
): string | undefined {
  if (result.lead) return result.reply?.text;
  if (!dispatch?.declaresResult) {
    return result.diagnostics.outcome === "success" ? undefined : result.text;
  }
  return result.diagnostics.outcome === "success" &&
    dispatch.outcomes?.length !== 0
    ? result.reply?.text
    : undefined;
}

export function runDispatchOutcome(result: {
  blocked?: BlockedReport;
  diagnostics: { errorMessage?: string | undefined; outcome: string };
}): { errorMessage?: string; outcome: "blocked" | "completed" | "failed" } {
  if (result.diagnostics.outcome !== "success") {
    return {
      errorMessage:
        result.diagnostics.errorMessage ??
        `Agent turn ended with ${result.diagnostics.outcome}.`,
      outcome: "failed",
    };
  }
  if (result.blocked) {
    return { errorMessage: result.blocked.missing, outcome: "blocked" };
  }
  return { outcome: "completed" };
}
