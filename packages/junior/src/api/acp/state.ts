import type { Lock, StateAdapter } from "chat";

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
