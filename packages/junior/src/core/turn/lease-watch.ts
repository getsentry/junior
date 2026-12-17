import type { EngineContext } from "@/core/engine-context";
import { holdsLease, type TurnLease } from "@/core/turn/state";
import { StepDeadlineError } from "@/core/turn/step";

const LEASE_CHECK_INTERVAL_MS = 1_000;

export async function whileLeased<T>(
  { executor, log }: Pick<EngineContext, "executor" | "log">,
  lease: TurnLease,
  deadlineAtMs: number,
  run: (signal: AbortSignal, leaseLost: () => void) => Promise<T>,
): Promise<{ value: T } | { stopped: "lease_lost" | "deadline" }> {
  const abort = new AbortController();
  const leaseLost = () =>
    abort.abort(new Error("The Turn was cancelled or taken over"));
  let checking = false;
  let failureLogged = false;
  const check = async () => {
    if (checking || abort.signal.aborted) {
      return;
    }
    checking = true;
    try {
      if (!(await holdsLease({ executor }, lease))) {
        leaseLost();
      }
    } catch (error) {
      if (!failureLogged) {
        failureLogged = true;
        log.exception(error, "turn.lease_check.failed", {
          "app.turn.id": lease.turnId,
        });
      }
    } finally {
      checking = false;
    }
  };
  const timer = setInterval(() => void check(), LEASE_CHECK_INTERVAL_MS);
  timer.unref?.();
  const deadline = setTimeout(
    () => {
      if (!abort.signal.aborted) {
        log.warn("turn.step.deadline_reached", { "app.turn.id": lease.turnId });
        abort.abort(
          new StepDeadlineError("The invocation reached its deadline"),
        );
      }
    },
    Math.max(0, deadlineAtMs - Date.now()),
  );
  deadline.unref?.();
  try {
    return { value: await run(abort.signal, leaseLost) };
  } catch (error) {
    if (abort.signal.aborted) {
      if (error !== abort.signal.reason) {
        log.exception(error, "turn.step.error_after_abort", {
          "app.turn.id": lease.turnId,
        });
      }
      return {
        stopped:
          abort.signal.reason instanceof StepDeadlineError
            ? "deadline"
            : "lease_lost",
      };
    }
    throw error;
  } finally {
    clearInterval(timer);
    clearTimeout(deadline);
  }
}
