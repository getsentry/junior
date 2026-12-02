import { AsyncLocalStorage } from "node:async_hooks";
import diagnosticsChannel from "node:diagnostics_channel";

/** The context that node-redis passes to each event of one command. */
type RedisCall = { args?: readonly string[] };

// node-redis traces each command that it sends on this channel, also each
// command of a pipeline.
const COMMAND_CHANNEL = diagnosticsChannel.tracingChannel<RedisCall, RedisCall>(
  "node-redis:command",
);

const ignore = () => {};

// Only the commands of the measured call count, not those of other work.
const measuredCalls = new AsyncLocalStorage<object>();

/**
 * Run `call` and return the Redis commands that it sends, such as
 * `GET <key>`, in start order.
 */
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
