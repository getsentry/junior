import { waitUntil } from "@vercel/functions";

export type WaitUntilFn = (
  task: Promise<unknown> | (() => Promise<unknown>),
) => void;

export const vercelWaitUntil: WaitUntilFn = (task) =>
  waitUntil(typeof task === "function" ? task() : task);
