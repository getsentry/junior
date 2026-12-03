import { afterEach, describe, expect, it } from "vitest";
import { readChatConfig } from "@/chat/config";

const ORIGINAL_ENV = { ...process.env };

function setOrDelete(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

describe("state adapter resolution decision matrix", () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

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
      setOrDelete("JUNIOR_STATE_ADAPTER", adapter);
      setOrDelete("REDIS_URL", redisUrl);
      expect(readChatConfig(process.env).state.adapter).toBe(expectedAdapter);
    },
  );

  it("reads the optional state key prefix", () => {
    setOrDelete("JUNIOR_STATE_KEY_PREFIX", "junior:test:123");
    expect(readChatConfig(process.env).state.keyPrefix).toBe("junior:test:123");
  });
});
