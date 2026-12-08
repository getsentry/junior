import type {
  EventInput,
  PluginEgress,
  PluginState,
} from "@sentry/junior-plugin-api";
import { PluginToolInputError } from "@sentry/junior-plugin-api";
import { bindPluginTools } from "@sentry/junior-testing/plugin-tool";
import { afterEach, describe, expect, it, vi } from "vitest";
import { xdotcomPlugin } from "../src";

const SELF = { id: "100", username: "JuniorBot" };
const ALLOWED = { id: "200", username: "GetSentry" };
const STRANGER = { id: "300", username: "stranger" };
const options = { toolCallId: "call" };

const plugin = xdotcomPlugin({ replyAllowlist: ["@getsentry"] });
const listedOperations =
  plugin.manifest?.accounts?.serviceAccount?.operations ?? [];

type Call = { operation: string; method: string; url: URL; body: unknown };

/**
 * Fake X behind plugin egress, which stands in for the host adding the
 * service account's token.
 */
function fakeX() {
  const x = {
    calls: [] as Call[],
    connected: true,
    posts: new Map([
      ["11", { id: "11", text: "hi @JuniorBot", author_id: ALLOWED.id }],
      ["12", { id: "12", text: "hey @JuniorBot", author_id: STRANGER.id }],
    ]),
    // Newest first, as X lists them.
    mentions: [] as Array<{ id: string; text: string; author_id: string }>,
  };
  const users = [SELF, ALLOWED, STRANGER];
  const egress: PluginEgress = {
    async fetch(input) {
      expect(input.provider).toBe("xdotcom");
      expect(listedOperations).toContain(input.operation);
      expect(input.request.headers.get("authorization")).toBeNull();
      if (!x.connected) return new Response("auth required", { status: 401 });
      const url = new URL(input.request.url);
      const text = await input.request.text();
      x.calls.push({
        operation: input.operation,
        method: input.request.method,
        url,
        body: text ? JSON.parse(text) : undefined,
      });
      const route = `${input.request.method} ${url.pathname}`;
      if (route === "GET /2/users/me") return Response.json({ data: SELF });
      if (route === "POST /2/tweets") {
        return Response.json({ data: { id: "99", text: "" } });
      }
      const post = x.posts.get(url.pathname.replace("/2/tweets/", ""));
      if (input.request.method === "GET" && post) {
        return Response.json({
          data: post,
          includes: { users: users.filter((u) => u.id === post.author_id) },
        });
      }
      if (route === `GET /2/users/${SELF.id}/mentions`) {
        const sinceId = url.searchParams.get("since_id");
        const data = x.mentions.filter(
          (m) => !sinceId || BigInt(m.id) > BigInt(sinceId),
        );
        if (!data[0]) return Response.json({ meta: { result_count: 0 } });
        return Response.json({
          data,
          includes: { users },
          meta: { result_count: data.length, newest_id: data[0].id },
        });
      }
      return Response.json({ title: "Not Found" }, { status: 404 });
    },
  };
  return { x, egress };
}

function memoryState(): PluginState {
  const stored = new Map<string, unknown>();
  return {
    async delete(key) {
      stored.delete(key);
    },
    async get<T>(key: string) {
      return stored.get(key) as T | undefined;
    },
    async set(key, value) {
      stored.set(key, value);
    },
    async setIfNotExists(key, value) {
      if (stored.has(key)) return false;
      stored.set(key, value);
      return true;
    },
    async withLock(_key, _ttlMs, callback) {
      return { acquired: true, value: await callback() };
    },
  };
}

function postTool(egress: PluginEgress) {
  return bindPluginTools(plugin.hooks?.tools?.(), {
    egress,
    state: memoryState(),
    users: { replaceSlackMentions: async <T>(value: T) => value },
  } as never)["post"]!;
}

function heartbeat(egress: PluginEgress, state: PluginState) {
  const published: EventInput[] = [];
  const run = () =>
    plugin.hooks!.heartbeat!({
      egress,
      events: {
        async publish(event: EventInput) {
          published.push(event);
        },
      },
      state,
    } as never);
  return { published, run };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("xdotcom_post", () => {
  it("replies only to posts by allowlisted accounts", async () => {
    const { x, egress } = fakeX();
    const post = postTool(egress);

    await expect(
      post.execute({ text: "thanks!", reply_to_post_id: "12" }, options),
    ).rejects.toMatchObject({
      constructor: PluginToolInputError,
      reason: "reply_not_allowlisted",
    });
    await expect(
      post.execute({ text: "hi @stranger and @GetSentry" }, options),
    ).rejects.toMatchObject({ reason: "mention_not_allowlisted" });
    expect(x.calls.filter((call) => call.method === "POST")).toEqual([]);

    await expect(
      post.execute({ text: "thanks!", reply_to_post_id: "11" }, options),
    ).resolves.toEqual({
      post_id: "99",
      url: "https://x.com/JuniorBot/status/99",
      in_reply_to_post_id: "11",
      in_reply_to_username: "GetSentry",
    });
    expect(x.calls.find((call) => call.method === "POST")).toMatchObject({
      operation: "xdotcom.post",
      body: { text: "thanks!", reply: { in_reply_to_tweet_id: "11" } },
    });
  });

  it("counts every post as world", async () => {
    await expect(
      plugin.hooks
        ?.tools?.()
        ["post"]?.guardian?.({ text: "hello" } as never, {} as never),
    ).resolves.toEqual({
      target: "new post on the install's X account",
      audience: "world",
    });
  });
});

describe("mention events", () => {
  it("publishes mentions after the first poll, oldest first", async () => {
    vi.stubEnv("X_CLIENT_ID", "client");
    const { x, egress } = fakeX();
    const state = memoryState();
    const { published, run } = heartbeat(egress, state);

    // The first poll records where to start, so old mentions stay quiet.
    x.mentions = [{ id: "50", text: "old @JuniorBot", author_id: "300" }];
    await run();
    expect(published).toEqual([]);

    x.mentions = [
      { id: "53", text: "mine", author_id: SELF.id },
      { id: "52", text: "@JuniorBot nope", author_id: STRANGER.id },
      { id: "51", text: "@JuniorBot help", author_id: ALLOWED.id },
      ...x.mentions,
    ];
    await run();
    expect(published).toEqual([
      expect.objectContaining({
        eventKey: "mention:51",
        eventType: "mention.created",
        identifier: "juniorbot",
        trustedSummary:
          "@GetSentry mentioned @JuniorBot on X: https://x.com/GetSentry/status/51",
        data: {
          postId: "51",
          url: "https://x.com/GetSentry/status/51",
          authorId: ALLOWED.id,
          authorUsername: "getsentry",
          allowlisted: true,
        },
        author: {
          handle: "GetSentry",
          subjectId: ALLOWED.id,
          text: "@JuniorBot help",
        },
      }),
      expect.objectContaining({
        eventKey: "mention:52",
        data: expect.objectContaining({ allowlisted: false }),
      }),
    ]);

    await run();
    expect(published).toHaveLength(2);
  });

  it("waits quietly until an Admin connects the account", async () => {
    vi.stubEnv("X_CLIENT_ID", "client");
    const { x, egress } = fakeX();
    x.connected = false;
    const { published, run } = heartbeat(egress, memoryState());
    await expect(run()).resolves.toBeUndefined();
    expect(published).toEqual([]);
  });
});
