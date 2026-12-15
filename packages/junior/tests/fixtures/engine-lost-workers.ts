import type { AsyncLocalStorage } from "node:async_hooks";

export type FixtureWorker = { lose(returns?: Promise<void>): void };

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
