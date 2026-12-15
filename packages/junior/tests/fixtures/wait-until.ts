import type { WaitUntilFn } from "@/handlers/types";

export class WaitUntilCollector {
  #tasks: Promise<unknown>[] = [];

  readonly fn: WaitUntilFn = (task) => {
    this.#tasks.push(typeof task === "function" ? task() : task);
  };

  pendingCount(): number {
    return this.#tasks.length;
  }

  async flush(): Promise<void> {
    while (this.#tasks.length > 0) {
      await this.#tasks.shift();
    }
  }
}

export function createWaitUntilCollector(): WaitUntilCollector {
  return new WaitUntilCollector();
}
