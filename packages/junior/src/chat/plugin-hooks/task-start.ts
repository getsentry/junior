import {
  pluginTaskStartInputSchema,
  type PluginStartedTaskDefinition,
  type PluginTasks,
  type PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { startedPluginTaskIdempotencyKey } from "@/chat/plugins/task-queue";
import type { SendPluginTask } from "@/chat/plugins/task-queue";

export function startedTaskDefinition(
  tasks: PluginTasks | undefined,
  name: string,
): PluginStartedTaskDefinition | undefined {
  if (!tasks || !Object.hasOwn(tasks, name)) return undefined;
  const task = tasks[name];
  return task?.payload ? task : undefined;
}

export function createPluginTaskStarter(args: {
  plugin: string;
  send: SendPluginTask;
  tasks: PluginTasks | undefined;
}): PluginTaskStarter {
  const pluginName = args.plugin;
  return {
    async start(input) {
      const { delaySeconds, key, name, payload } =
        pluginTaskStartInputSchema.parse(input);
      const task = startedTaskDefinition(args.tasks, name);
      if (!task) {
        throw new Error(
          `Plugin task "${pluginName}.${name}" has no payload schema, so tasks.start cannot start it`,
        );
      }
      const json: unknown = JSON.parse(JSON.stringify(payload) ?? "null");
      const sent = z.json().parse(json);
      task.payload.parse(sent);
      await args.send(
        { name, payload: sent, plugin: pluginName },
        {
          delaySeconds,
          idempotencyKey: startedPluginTaskIdempotencyKey({
            key,
            name,
            plugin: pluginName,
          }),
        },
      );
    },
  };
}
