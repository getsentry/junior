import { createHmac } from "node:crypto";
import type {
  ConversationAnnotationInput,
  ConversationChangeBatch,
  EventInput,
  EventPublisher,
  GuardianContext,
  HeartbeatHookContext,
  ObjectSubject,
  PluginHttpCache,
  PluginInboxItemRecord,
  PluginReviewNotice,
  PluginStartedTaskContext,
  PluginState,
  PluginTaskStartInput,
} from "@sentry/junior-plugin-api";
import { expect } from "vitest";
import { githubPlugin } from "../src/index";
import { conversationChangesThrough } from "./conversation-changes";
import { shownAsk, type GitHubFixture } from "./github-db";

/** A signed GitHub webhook delivery. */

/** The key of a plugin item's subject in the harness: `<kind>:<id>`. */
export function subjectKey(subject: { id: string; kind: string }): string {
  return `${subject.kind}:${subject.id}`;
}

export function signedRequest(input: {
  body: unknown;
  deliveryId: string;
  eventName: string;
}): Request {
  const body = JSON.stringify(input.body);
  return new Request("https://example.test/api/webhooks/github", {
    method: "POST",
    headers: {
      "x-github-delivery": input.deliveryId,
      "x-github-event": input.eventName,
      "x-hub-signature-256": `sha256=${createHmac("sha256", "test-secret")
        .update(body)
        .digest("hex")}`,
    },
    body,
  });
}

/** A plugin cache in memory with no TTL, so a test reads what a hook wrote. */
export function memoryCache(): HeartbeatHookContext["cache"] {
  const cacheEntries = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return cacheEntries.get(key) as T | undefined;
    },
    async getMany<T>(keys: readonly string[]) {
      return keys.map((key) => cacheEntries.get(key) as T | undefined);
    },
    async getOrLoad<T>(
      key: string,
      load: () => Promise<{ value: T }>,
      options?: { refresh?: boolean },
    ) {
      if (!options?.refresh && cacheEntries.has(key)) {
        return cacheEntries.get(key) as T;
      }
      const { value } = await load();
      cacheEntries.set(key, value);
      return value;
    },
    async update<T>(
      key: string,
      next: (current: T | undefined) => { value: T } | undefined,
    ) {
      const entry = next(cacheEntries.get(key) as T | undefined);
      if (entry) cacheEntries.set(key, entry.value);
    },
    async delete(key) {
      cacheEntries.delete(key);
    },
  };
}

/**
 * What a `guardian` reads in a test: repositories that GitHub reports with
 * `visibility`, and code-change records that hold this work's pull request
 * only when `own` is true.
 */
export function guardianContext(
  options: { own?: boolean; visibility?: { private: boolean } } = {},
): GuardianContext {
  return {
    cache: memoryCache(),
    egress: {
      async fetch() {
        return options.visibility
          ? Response.json(options.visibility)
          : Response.json({ message: "Not Found" }, { status: 404 });
      },
    },
    codeChanges: {
      async list() {
        return options.own ? [{} as never] : [];
      },
    },
    async conversationIds() {
      return ["conversation-1"];
    },
  };
}

/**
 * Core owns the HTTP cache, so these reads go to GitHub as they are. Core
 * integration tests cover the saved ETags.
 */
export const passThroughHttpCache: PluginHttpCache = {
  fetch: async ({ send }) => await send({}),
};

/** Plugin state in memory, with expiry. */
export function memoryState(): PluginState {
  const stored = new Map<string, { expiresAtMs: number; value: unknown }>();
  const live = (key: string) => {
    const entry = stored.get(key);
    if (entry && entry.expiresAtMs <= Date.now()) stored.delete(key);
    return stored.get(key);
  };
  const store = (key: string, value: unknown, ttlMs?: number) => {
    stored.set(key, {
      expiresAtMs: ttlMs ? Date.now() + ttlMs : Infinity,
      value: structuredClone(value),
    });
  };
  return {
    async delete(key) {
      stored.delete(key);
    },
    async get<T>(key: string) {
      return live(key)?.value as T | undefined;
    },
    async set(key, value, ttlMs) {
      store(key, value, ttlMs);
    },
    async setIfNotExists(key, value, ttlMs) {
      if (live(key)) return false;
      store(key, value, ttlMs);
      return true;
    },
    async withLock(_key, _ttlMs, callback) {
      return { acquired: true, value: await callback() };
    },
  };
}

/**
 * The GitHub plugin's webhook route and heartbeat with real wiring, and fake
 * Junior services that record what the plugin sends them. The Watch made
 * after Junior creates pull request getsentry/junior#946 matches events.
 */
export function createPluginHarness(
  fixture: GitHubFixture,
  /** The people that the plugin reads. Nobody, unless a test sets them. */
  users: PluginStartedTaskContext["users"] = {
    async findLinkedIdentityIds() {
      return new Map();
    },
    async readIdentity() {
      return undefined;
    },
  },
) {
  const recorded = {
    annotations: [] as Array<{
      annotation: ConversationAnnotationInput;
      conversationId: string;
    }>,
    /** Batches of annotation and Inbox item changes, in order. */
    batches: [] as ConversationChangeBatch[],
    /** Objects that a heartbeat said changed, so open pages read them again. */
    changedObjects: [] as ObjectSubject[],
    closedNotices: [] as string[],
    heartbeatLogs: [] as Array<[level: string, message: string]>,
    /** Counter metrics that webhooks added. */
    metrics: [] as Array<{
      attributes?: Record<string, string | number | boolean>;
      name: string;
      value: number;
    }>,
    /** Tasks that the plugin started and that have not run yet. */
    startedTasks: [] as PluginTaskStartInput[],
    /** Inbox items added. A change to an open item adds none. */
    notices: [] as Array<{
      conversationId: string;
      /** With the ask that the Inbox shows when the item changes. */
      notice: PluginReviewNotice & { ask?: string | undefined };
    }>,
    published: [] as EventInput[],
    /** Watches that the plugin made, with the events published before. */
    subscribed: [] as Array<{
      events: string[];
      identifier: string;
      publishedBefore: number;
    }>,
  };
  /**
   * Whether any Watch gets comments, conflicts, and conflict fixes on 946,
   * and whether the Conversation that asked for 946 has its own conflict
   * Watch.
   */
  const watches = {
    comments: true,
    conflicts: true,
    fixes: false,
    ownConflicts: true,
  };
  /** Inbox and publish calls that fail before one succeeds. */
  const failures = { publish: 0, upsert: 0 };
  const state = memoryState();
  const { codeChanges } = fixture.codeIndex;
  /**
   * The items of each subject, newest first, with the assignees of the
   * open one, like core's item history.
   */
  const items = new Map<
    string,
    Array<PluginInboxItemRecord & { assignees: string[] }>
  >();
  let itemCount = 0;
  const openItem = (key: string) => {
    const latest = items.get(key)?.[0];
    return latest?.status === "open" ? latest : undefined;
  };
  /** Close the open item of a subject, and return whether one was open. */
  const closeItem = (
    key: string,
    close: Pick<PluginInboxItemRecord, "action" | "closedAtMs" | "status">,
  ): boolean => {
    const item = openItem(key);
    if (!item) return false;
    Object.assign(item, { closedAtMs: Date.now(), ...close });
    return true;
  };
  const events: EventPublisher = {
    async hasMatch(candidates) {
      return candidates.some(
        (event) =>
          event.identifier === "getsentry/junior#946" &&
          (event.eventType === "pull_request.merge_conflict"
            ? watches.conflicts
            : event.eventType === "pull_request.merge_conflict.resolved"
              ? watches.fixes
              : watches.comments),
      );
    },
    async publish(event) {
      if (failures.publish > 0) {
        failures.publish -= 1;
        throw new Error("The event queue is down");
      }
      recorded.published.push(event);
    },
  };
  const inboxItems: HeartbeatHookContext["inboxItems"] = {
    forConversation(conversationId) {
      return {
        async history(subject) {
          return (items.get(subjectKey(subject)) ?? []).map(
            ({ assignees: _assignees, ...record }) => ({ ...record }),
          );
        },
        async upsert(notice) {
          if (failures.upsert > 0) {
            failures.upsert -= 1;
            throw new Error("The Inbox is down");
          }
          // Like core: a person joins only when asked, and the item
          // closes when nobody is left. `notices` records each item that
          // opens and each ask that pushes.
          const key = subjectKey(notice.subject);
          const on = openItem(key);
          const assignees = notice.assigneeIdentityIds.filter(
            (id) =>
              notice.askedIdentityIds.includes(id) ||
              on?.assignees.includes(id),
          );
          if (assignees.length === 0) {
            if (closeItem(key, { status: "done" })) {
              recorded.closedNotices.push(key);
            }
            return;
          }
          if (on) {
            on.assignees = assignees;
            if (notice.askedIdentityIds.length === 0) return;
          } else {
            itemCount += 1;
            items.set(key, [
              { assignees, id: `item-${itemCount}`, status: "open" },
              ...(items.get(key) ?? []),
            ]);
          }
          recorded.notices.push({
            conversationId,
            notice: { ...notice, ask: await shownAsk(fixture, notice.subject) },
          });
        },
        async close(input) {
          const key = subjectKey(input.subject);
          if (!closeItem(key, { status: input.status })) return false;
          recorded.closedNotices.push(key);
          return true;
        },
      };
    },
  };
  const cache = memoryCache();

  async function deliver(request: Request): Promise<void> {
    const unused = () => {
      throw new Error("GitHub webhooks do not dispatch agents");
    };
    const annotations: HeartbeatHookContext["annotations"] = {
      async listObjects() {
        return [];
      },
      async nameObject() {},
      async objectsMoved() {},
      async objectChanged() {},
      forConversation() {
        return {
          async upsert() {},
          async remove() {},
          async list() {
            return [];
          },
        };
      },
    };
    const [route] = githubPlugin().hooks!.routes!({
      agent: { dispatchForIdentity: unused },
      annotations,
      cache,
      codeChanges,
      httpCache: passThroughHttpCache,
      conversationChanges: conversationChangesThrough({
        batches: recorded.batches,
        inboxItems,
      }),
      db: fixture.db(),
      events,
      log: {
        count: (name, value, attributes) =>
          recorded.metrics.push({
            name,
            value,
            ...(attributes ? { attributes } : undefined),
          }),
        error() {},
        info() {},
        warn() {},
      },
      plugin: { name: "github" },
      inboxItems,
      state,
      tasks: {
        async start(input) {
          recorded.startedTasks.push(input);
        },
      },
      users,
    });
    if (!route) throw new Error("The GitHub plugin has no webhook route");
    const response = await route.handler(request);
    expect(response.status).toBe(202);
  }

  async function heartbeat(nowMs: number): Promise<void> {
    const unused = () => {
      throw new Error("The GitHub heartbeat does not use this");
    };
    const annotations: HeartbeatHookContext["annotations"] = {
      async listObjects() {
        return [];
      },
      async nameObject() {},
      async objectsMoved() {},
      async objectChanged(subject) {
        recorded.changedObjects.push(subject);
      },
      forConversation(conversationId) {
        return {
          async upsert(annotation) {
            recorded.annotations.push({ annotation, conversationId });
          },
          async remove() {},
          async list() {
            return [];
          },
        };
      },
    };
    await githubPlugin().hooks!.heartbeat!({
      agent: { dispatch: unused, dispatchForIdentity: unused, get: unused },
      annotations,
      cache,
      codeChanges,
      conversationChanges: conversationChangesThrough({
        batches: recorded.batches,
        inboxItems,
      }),
      db: fixture.db(),
      embedder: { embedTexts: unused, model: "unused", provider: "unused" },
      events,
      log: {
        count() {},
        error: (message) => recorded.heartbeatLogs.push(["error", message]),
        info() {},
        warn: (message) => recorded.heartbeatLogs.push(["warn", message]),
      },
      nowMs,
      plugin: { name: "github" },
      inboxItems,
      state,
      tasks: {
        async start(input) {
          recorded.startedTasks.push(input);
        },
      },
      users,
    });
  }

  /** Run the started tasks, as the plugin task queue does. */
  async function runStartedTasks(): Promise<void> {
    const unused = () => {
      throw new Error("The started GitHub tasks here do not use this");
    };
    for (const started of recorded.startedTasks.splice(0)) {
      const task = githubPlugin().tasks?.[started.name];
      if (!task?.payload) throw new Error(`No started task ${started.name}`);
      await task.run({
        annotations: {
          forConversation: unused,
          listObjects: async () => [],
          nameObject: unused,
          objectChanged: unused,
          objectsMoved: async () => {},
        },
        cache,
        codeChanges,
        conversationChanges: { apply: unused },
        db: fixture.db(),
        events,
        inboxItems,
        lastDelivery: false,
        log: {
          count() {},
          error: (message) => recorded.heartbeatLogs.push(["error", message]),
          info() {},
          warn: (message) => recorded.heartbeatLogs.push(["warn", message]),
        },
        name: started.name,
        payload: task.payload.parse(started.payload),
        plugin: { name: "github" },
        state,
        tasks: {
          async start(input) {
            recorded.startedTasks.push(input);
          },
        },
        users,
      });
    }
  }

  /**
   * A person runs a kind action on an open item. Like core, the item closes
   * first, then the plugin gets the action.
   */
  async function act(input: {
    action: string;
    conversationId: string;
    itemId: string;
    nowMs: number;
    subject: { id: string; kind: string };
  }): Promise<void> {
    const key = subjectKey(input.subject);
    expect(openItem(key)?.id).toBe(input.itemId);
    closeItem(key, {
      action: input.action,
      closedAtMs: input.nowMs,
      status: "done",
    });
    await githubPlugin().hooks!.inboxItemAction!({
      ...input,
      cache,
      codeChanges,
      db: fixture.db(),
      events,
      log: { count() {}, error() {}, info() {}, warn() {} },
      plugin: { name: "github" },
      inboxItems,
      state,
      watches: {
        canSubscribe: true,
        // Only the Conversation's own Watch counts, not `hasMatch`.
        async watching({ eventType, identifier }) {
          return (
            input.conversationId === "slack:C1:1.0" &&
            identifier === "getsentry/junior#946" &&
            eventType === "pull_request.merge_conflict" &&
            watches.ownConflicts
          );
        },
        async subscribe({ events: watched, resource }) {
          recorded.subscribed.push({
            events: watched,
            identifier: resource.identifier,
            publishedBefore: recorded.published.length,
          });
          if (watched.includes("pull_request.merge_conflict")) {
            watches.conflicts = true;
            watches.ownConflicts = true;
          }
          return { events: watched, id: "watch-1" };
        },
      },
    });
  }

  /**
   * A person's Dismiss of an item that only they are on: core closes it and
   * tells the plugin nothing.
   */
  const dismiss = (key: string) => {
    closeItem(key, { status: "dismissed" });
  };

  return {
    ...recorded,
    act,
    cache,
    deliver,
    dismiss,
    events,
    failures,
    heartbeat,
    inboxItems,
    runStartedTasks,
    watches,
  };
}

export type PluginHarness = ReturnType<typeof createPluginHarness>;
