import { describe, expect, it } from "vitest";
import { readChatConfig } from "@/chat/config";

/** The test env, with each key set to its value, or removed when undefined. */
function envWith(
  values: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

describe("state adapter resolution decision matrix", () => {
  it.each([
    {
      label: "explicit memory adapter",
      adapter: "memory",
      redisUrl: undefined,
      expectedAdapter: "memory",
    },
    {
      label: "explicit redis adapter with URL",
      adapter: undefined,
      redisUrl: "redis://localhost:6379",
      expectedAdapter: "redis",
    },
    {
      label: "memory adapter ignores REDIS_URL",
      adapter: "memory",
      redisUrl: "redis://localhost:6379",
      expectedAdapter: "memory",
    },
    {
      label: "default adapter is redis",
      adapter: undefined,
      redisUrl: undefined,
      expectedAdapter: "redis",
    },
  ])(
    "$label (adapter=$adapter redisUrl=$redisUrl)",
    ({ adapter, redisUrl, expectedAdapter }) => {
      const env = envWith({
        JUNIOR_STATE_ADAPTER: adapter,
        REDIS_URL: redisUrl,
      });
      expect(readChatConfig(env).state.adapter).toBe(expectedAdapter);
    },
  );

  it("reads the optional state key prefix", () => {
    const env = envWith({ JUNIOR_STATE_KEY_PREFIX: "junior:test:123" });
    expect(readChatConfig(env).state.keyPrefix).toBe("junior:test:123");
  });
});
