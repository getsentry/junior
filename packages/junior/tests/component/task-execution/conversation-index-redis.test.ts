import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AppState,
  connectedRedisState,
  createAppState,
} from "@/chat/state/adapter";
import {
  CONVERSATION_ACTIVE_INDEX_KEY,
  CONVERSATION_BY_ACTIVITY_INDEX_KEY,
  listActiveConversationIds,
  listConversationsByActivity,
  requestConversationWork,
} from "@/chat/task-execution/store";
import { SLACK_DESTINATION } from "../../fixtures/conversation-work";
import { useAppContext } from "../../fixtures/app-context";
import { measureRedis } from "../../fixtures/redis-budget";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

describe("conversation index Redis storage", () => {
  let keyPrefix: string;
  let state: AppState;

  // Each case runs on real Redis under its own key prefix. CI runs Redis at
  // REDIS_URL. Locally, compose.yaml runs it on port 6382.
  const openRedisState = () => {
    const config = testApp().config;
    keyPrefix = `junior_test_${randomUUID()}`;
    state = createAppState({
      ...config,
      state: {
        ...config.state,
        adapter: "redis",
        redisUrl: process.env["REDIS_URL"]?.trim() || "redis://localhost:6382",
        keyPrefix,
      },
    });
    return state;
  };

  afterEach(async () => {
    const redis = await connectedRedisState(state);
    const client = redis!.adapter.getClient();
    const keys = (await client.sendCommand([
      "KEYS",
      `*${keyPrefix}*`,
    ])) as string[];
    if (keys.length > 0) await client.sendCommand(["DEL", ...keys]);
    await state.close();
  });

  it("writes conversation indexes with Redis sorted set commands", async () => {
    const redisState = openRedisState();

    const { commands } = await measureRedis(() =>
      requestConversationWork(testApp(), {
        state: redisState,
        conversationId: "conversation-redis",
        destination: SLACK_DESTINATION,
        nowMs: 1_000,
      }),
    );

    const byActivityKey = `${keyPrefix}:${CONVERSATION_BY_ACTIVITY_INDEX_KEY}`;
    const activeKey = `${keyPrefix}:${CONVERSATION_ACTIVE_INDEX_KEY}`;
    expect(commands).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `^EVAL .*redis\\.call\\("ZADD".* 1 ${byActivityKey} 1000 conversation-redis \\d+ 10000$`,
          "s",
        ),
      ),
    );
    expect(commands).toContainEqual(`ZADD ${activeKey} ? ?`);
    expect(commands).toContainEqual(
      expect.stringMatching(new RegExp(`^PEXPIRE ${activeKey} \\d+$`)),
    );
    await expect(
      redisState.get(CONVERSATION_ACTIVE_INDEX_KEY),
    ).resolves.toBeNull();
  });

  it("reads conversation indexes with Redis sorted set commands", async () => {
    const redisState = openRedisState();
    await requestConversationWork(testApp(), {
      state: redisState,
      conversationId: "conversation-redis",
      destination: SLACK_DESTINATION,
      nowMs: 1_000,
    });

    const { commands, result } = await measureRedis(async () => ({
      active: await listActiveConversationIds({
        limit: 5,
        staleBeforeMs: 2_000,
        state: redisState,
      }),
      byActivity: await listConversationsByActivity({
        limit: 5,
        state: redisState,
      }),
    }));

    expect(result).toEqual({
      active: ["conversation-redis"],
      byActivity: [
        expect.objectContaining({ conversationId: "conversation-redis" }),
      ],
    });
    expect(commands).toContainEqual(
      `ZRANGEBYSCORE ${keyPrefix}:${CONVERSATION_ACTIVE_INDEX_KEY} -inf 2000 WITHSCORES LIMIT 0 5`,
    );
    expect(commands).toContainEqual(
      `ZREVRANGE ${keyPrefix}:${CONVERSATION_BY_ACTIVITY_INDEX_KEY} 0 4 WITHSCORES`,
    );
  });
});
