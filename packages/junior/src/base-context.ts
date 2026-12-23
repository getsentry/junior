import type { AppState } from "@/chat/state/adapter";
import type { JuniorConfig } from "@/config";
import type { JuniorSqlExecutor } from "@/db/db";
import type { QueueProvider } from "@/queue/contract";

export interface Clock {
  now(): number;
}

export interface BaseContext {
  config: JuniorConfig;
  sql: JuniorSqlExecutor;
  state: AppState;
  queue: QueueProvider;
  clock: Clock;
}
