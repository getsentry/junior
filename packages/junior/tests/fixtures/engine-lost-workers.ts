// A worker that a test kills from inside its run, such as from a plugin
// hook, as a killed process.
import type { AsyncLocalStorage } from "node:async_hooks";

/** The engine fixture's worker of the current run. */
export type FixtureWorker = { lose(returns?: Promise<void>): void };

/**
 * Kills the worker that runs the caller. Its wait does not settle while the
 * test runs; `failWaits` rejects every wait at teardown, so its dead run can
 * end.
 */
export function createLostWorkers(workers: AsyncLocalStorage<FixtureWorker>) {
  const waits: Array<() => void> = [];
  return {
    loseWorker: () =>
      new Promise<never>((_, reject) => {
        const worker = workers.getStore();
        if (!worker) throw new Error("loseWorker ran in no worker");
        waits.push(() => reject(new Error("The worker was lost")));
        worker.lose();
      }),
    failWaits: () => {
      for (const fail of waits.splice(0)) fail();
    },
  };
}
