import type { Lock, StateAdapter } from "chat";

export type AcpLock = Lock;

export type AcpState = Pick<
  StateAdapter,
  | "acquireLock"
  | "appendToList"
  | "delete"
  | "extendLock"
  | "get"
  | "getList"
  | "releaseLock"
  | "set"
>;
