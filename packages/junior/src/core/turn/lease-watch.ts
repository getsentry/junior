// Watches the lease of a running step: its signal aborts when the lease is
// lost or the invocation reaches its deadline.
import type { EngineContext } from "@/core/engine-context";
import { holdsLease, type TurnLease } from "@/core/turn/state";
import { StepDeadlineError } from "@/core/turn/step";

// How often a running step checks that its lease still holds. A cancel or a
// takeover stops the step's model request and tools within this time.
const LEASE_CHECK_INTERVAL_MS = 1_000;

/**
 * Runs `run`, the step and the prompt it builds, and aborts its signal when a
 * check or `run`'s `leaseLost` finds that the lease is lost, or at
 * `deadlineAtMs`. `stopped` says why `run` threw its abort reason. After
 * `lease_lost` the new lease holder or the cancel owns the Turn, so this
 * invocation writes nothing.
 */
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
      // A failed check proves nothing about the lease, so the step goes on.
      // The commit fence still discards it if the lease is lost.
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
    // runStep and assemblePrompt throw the abort reason when their signal
    // aborts. Another error after an abort may be a bug, but the step stops
    // anyway, so it is only logged.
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
