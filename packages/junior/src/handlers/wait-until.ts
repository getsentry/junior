import { waitUntil } from "@vercel/functions";
import type { WaitUntilFn } from "@/wait-until";

export const vercelWaitUntil: WaitUntilFn = (task) =>
  waitUntil(typeof task === "function" ? task() : task);
