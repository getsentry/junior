import { describe, expect, it } from "vitest";
import { turnFailureLabels } from "@/threads/turn-failure-labels";

describe("turnFailureLabels", () => {
  it("maps core failure codes to API labels", () => {
    const failures: Parameters<typeof turnFailureLabels>[0][] = [
      { failureCode: "step_failed" },
      { failureCode: "attempts_exhausted", failureReason: "timeout" },
      { failureCode: "model_failed", failureReason: "rate_limit" },
      { failureCode: "step_failed", failureReason: "reply_refused" },
      { failureCode: "delivery_failed" },
    ];
    expect(failures.map(turnFailureLabels)).toEqual([
      { failureCode: "agent_run_failed" },
      { failureCode: "agent_run_failed", failureReason: "timeout" },
      { failureCode: "model_execution_failed", failureReason: "rate_limit" },
      { failureCode: "delivery_failed" },
      { failureCode: "delivery_failed" },
    ]);
  });

  it("passes main-era labels through", () => {
    expect(
      turnFailureLabels({
        failureCode: "persistence_failed",
        failureReason: "network",
      }),
    ).toEqual({ failureCode: "persistence_failed", failureReason: "network" });
  });
});
