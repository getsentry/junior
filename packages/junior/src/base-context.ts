import type { AppState } from "@/chat/state/adapter";
import type { JuniorConfig } from "@/config";
import type { JuniorSqlExecutor } from "@/db/db";
import type { QueueProvider } from "@/queue/contract";

export interface Clock {
  now(): number;
}

export interface JuniorAppPaths {
  cwd: string;
  home: string;
  skillRoots: string[];
  pluginRoots: string[];
}

export interface AppPaths extends JuniorAppPaths {
  skillRoots: string[];
}

export interface BaseContext {
  paths: AppPaths;
  config: JuniorConfig;
  sql: JuniorSqlExecutor;
  state: AppState;
  queue: QueueProvider;
  clock: Clock;
}
