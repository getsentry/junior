import * as Sentry from "@/chat/sentry";
import type { SpanAttributes } from "@/core/telemetry";

type OpenRun = { turnId: string; span: Sentry.Span; steps: number };

type AgentRunStatus = "internal_error" | "cancelled";

const SPAN_STATUS_ERROR = 2;

export function wakeAgentRuns(agentName: string) {
  let open: OpenRun | undefined;

  const fail = (status: AgentRunStatus) => {
    open?.span.setStatus({ code: SPAN_STATUS_ERROR, message: status });
  };

  const end = (status?: AgentRunStatus) => {
    if (!open) {
      return;
    }
    if (status) {
      fail(status);
    }
    open.span.setAttribute("app.turn.step_count", open.steps);
    open.span.end();
    open = undefined;
  };

  return {
    inAgentRun: <T>(
      turnId: string,
      startAttributes: () => SpanAttributes,
      run: () => Promise<T>,
    ): Promise<T> => {
      if (open?.turnId !== turnId) {
        end();
        open = {
          turnId,
          steps: 0,
          span: Sentry.startInactiveSpan({
            name: `invoke_agent ${agentName}`,
            op: "gen_ai.invoke_agent",
            attributes: startAttributes(),
          }),
        };
      }
      open.steps += 1;
      return Sentry.withActiveSpan(open.span, run);
    },
    fail,
    end,
  };
}
