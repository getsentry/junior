import { waitUntil } from "@vercel/functions";
import type { WaitUntilFn } from "./types";

/** Keep background work alive after the response, as Vercel runs it. */
export const vercelWaitUntil: WaitUntilFn = (task) =>
  waitUntil(typeof task === "function" ? task() : task);
