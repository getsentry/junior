import { AsyncLocalStorage } from "node:async_hooks";
import diagnosticsChannel from "node:diagnostics_channel";

type RedisCall = { args?: readonly string[] };

const COMMAND_CHANNEL = diagnosticsChannel.tracingChannel<RedisCall, RedisCall>(
  "node-redis:command",
);

const ignore = () => {};

const measuredCalls = new AsyncLocalStorage<object>();

export async function measureRedis<T>(
  call: () => T | Promise<T>,
): Promise<{ commands: string[]; result: T }> {
  const owner = {};
  const commands: string[] = [];
  const subscriber = {
    start: (context: RedisCall) => {
      if (measuredCalls.getStore() === owner) {
        commands.push((context.args ?? []).join(" "));
      }
    },
    end: ignore,
    asyncStart: ignore,
    asyncEnd: ignore,
    error: ignore,
  };
  COMMAND_CHANNEL.subscribe(subscriber);
  try {
    const result = await measuredCalls.run(owner, async () => await call());
    return { commands, result };
  } finally {
    COMMAND_CHANNEL.unsubscribe(subscriber);
  }
}
