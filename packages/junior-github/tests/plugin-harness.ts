import { createHmac } from "node:crypto";
import type {
  ThreadAnnotationInput,
  ThreadChangeBatch,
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
    async threadIds() {
      return ["conversation-1"];
    },
  };
}

export const passThroughHttpCache: PluginHttpCache = {
  fetch: async ({ send }) => await send({}),
};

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

export function createPluginHarness(
  fixture: GitHubFixture,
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
      annotation: ThreadAnnotationInput;
      conversationId: string;
    }>,
    batches: [] as ThreadChangeBatch[],
    changedObjects: [] as ObjectSubject[],
    closedNotices: [] as string[],
    heartbeatLogs: [] as Array<[level: string, message: string]>,
    startedTasks: [] as PluginTaskStartInput[],
    notices: [] as Array<{
      conversationId: string;
      notice: PluginReviewNotice & { ask?: string | undefined };
    }>,
    published: [] as EventInput[],
    subscribed: [] as Array<{
      events: string[];
      identifier: string;
      publishedBefore: number;
    }>,
  };
  const watches = {
    comments: true,
    conflicts: true,
    fixes: false,
    ownConflicts: true,
    pullRequests: ["getsentry/junior#946"],
  };
  const failures = { publish: 0, upsert: 0 };
  const state = memoryState();
  const { codeChanges } = fixture.codeIndex;
  const items = new Map<
    string,
    Array<PluginInboxItemRecord & { assignees: string[] }>
  >();
  let itemCount = 0;
  const openItem = (key: string) => {
    const latest = items.get(key)?.[0];
    return latest?.status === "open" ? latest : undefined;
  };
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
          watches.pullRequests.includes(event.identifier) &&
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
    forThread(conversationId) {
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
      forThread() {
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
      threadChanges: conversationChangesThrough({
        batches: recorded.batches,
        inboxItems,
      }),
      db: fixture.db(),
      events,
      log: { error() {}, info() {}, warn() {} },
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
      forThread(conversationId) {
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
      directoryGroups: { listDue: unused, replaceMembers: unused },
      egress: { fetch: unused },
      threadChanges: conversationChangesThrough({
        batches: recorded.batches,
        inboxItems,
      }),
      db: fixture.db(),
      embedder: { embedTexts: unused, model: "unused", provider: "unused" },
      events,
      log: {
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

  async function runStartedTasks(): Promise<void> {
    const unused = () => {
      throw new Error("The started GitHub tasks here do not use this");
    };
    for (const started of recorded.startedTasks.splice(0)) {
      const task = githubPlugin().tasks?.[started.name];
      if (!task?.payload) throw new Error(`No started task ${started.name}`);
      await task.run({
        annotations: {
          forThread: unused,
          listObjects: async () => [],
          nameObject: unused,
          async objectChanged(subject) {
            recorded.changedObjects.push(subject);
          },
          objectsMoved: async () => {},
        },
        cache,
        codeChanges,
        threadChanges: { apply: unused },
        db: fixture.db(),
        events,
        inboxItems,
        lastDelivery: false,
        log: {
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

  async function act(input: {
    action: string;
    threadId: string;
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
      log: { error() {}, info() {}, warn() {} },
      plugin: { name: "github" },
      inboxItems,
      state,
      watches: {
        canSubscribe: true,
        async watching({ eventType, identifier }) {
          return (
            input.threadId === "slack:C1:1.0" &&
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
