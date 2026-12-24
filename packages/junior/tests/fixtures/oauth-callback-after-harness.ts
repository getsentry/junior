import type { WaitUntilFn } from "@/wait-until";

export const waitUntilCallbacks: Array<() => Promise<unknown> | void> = [];

export const testWaitUntil: WaitUntilFn = (task) => {
  waitUntilCallbacks.push(typeof task === "function" ? task : () => task);
};
