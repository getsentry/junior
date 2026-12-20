import type { Lock, StateAdapter } from "chat";
import { MUTATION_LOCK_TTL_MS } from "@/chat/state/locks";

export const MUTATION_LOCK_OPTIONS = {
  keepAlive: true,
  ttlMs: MUTATION_LOCK_TTL_MS,
  waitMs: 5_000,
} as const;

export type AcpLock = Lock;

export type AcpState = Pick<
  StateAdapter,
  | "acquireLock"
  | "appendToList"
  | "delete"
  | "extendLock"
  | "forceReleaseLock"
  | "get"
  | "getList"
  | "releaseLock"
  | "set"
>;
