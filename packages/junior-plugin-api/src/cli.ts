import type { Command } from "commander";
import type { PluginContext } from "./context";

export interface PluginCliIo {
  writeError(text: string): Promise<void> | void;
  writeOutput(text: string): Promise<void> | void;
}

export interface PluginCliActionCommand {
  name: string;
  summary: string;
}

export interface PluginCliActionContext extends Pick<
  PluginContext,
  "db" | "log" | "plugin"
> {
  command: PluginCliActionCommand;
  io: PluginCliIo;
}

export type PluginCliActionHandler<Args extends unknown[] = unknown[]> = (
  ctx: PluginCliActionContext,
  ...args: Args
) => Promise<number | void> | number | void;

export interface PluginCliHost {
  action<Args extends unknown[]>(
    handler: PluginCliActionHandler<Args>,
  ): (...args: Args) => Promise<void>;
}

export interface PluginCliCommandDefinition {
  configure(command: Command, junior: PluginCliHost): void;
  name: string;
  summary: string;
}

export interface PluginCliDefinition {
  commands: PluginCliCommandDefinition[];
}
