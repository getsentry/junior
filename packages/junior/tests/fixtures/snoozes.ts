import { type AppContext } from "@/app/context";
import { generateKeyPairSync } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { vi } from "vitest";
import type { InboxSnoozeSubjectBody } from "@/inbox/snoozes/schema";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { upsertLinkedIdentity } from "@/chat/identities/sql";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";
import { insertInboxItem } from "@/inbox/store";
import { mswServer } from "../msw/server";
import type { ThreadFixture } from "./thread";

export const ROOT = "slack:CSNOOZE:1.000001";
export const PRIVATE_ROOT = "slack:CSNOOZE:2.000001";
export const NOW_MS = Date.parse("2026-10-01T12:00:00.000Z");

export async function user(app: AppContext, email: string): Promise<User> {
  const created = await resolveViewerUserFromSql(app, app.sql.db(), email);
  if (!created) throw new Error(`no user for ${email}`);
  await upsertLinkedIdentity(app, app.sql, created.id, {
    kind: "user",
    provider: "slack",
    providerSubjectId: `U-${email}`,
    providerTenantId: "T123",
  });
  return (await resolveViewerUserFromSql(app, app.sql.db(), email))!;
}

export async function thread(
  app: AppContext,
  conversationId: string,
  visibility: "private" | "public",
): Promise<void> {
  await app.stores.conversations.recordActivity({
    conversationId,
    destination: { platform: "slack", teamId: "T123", channelId: "CSNOOZE" },
    nowMs: NOW_MS,
    source: "slack",
    visibility,
  });
}

export async function addItem(
  app: AppContext,
  conversationId: string,
  assignees: User[],
  title: string,
  ownerConversationId = conversationId,
  linkedConversationIds: string[] = [],
): Promise<string> {
  const item = await insertInboxItem(app, app.sql.db(), {
    subject: { id: title, kind: "question" },
    owner: { id: ownerConversationId, kind: "conversation" },
    assignedToEveryone: false,
    assigneeUserIds: assignees.map((assignee) => assignee.id),
    body: title,
    conversationIds: [conversationId, ...linkedConversationIds],
    kind: "action",
    nowMs: Date.now(),
    request: {
      fields: [
        {
          id: "decision",
          kind: "choice",
          label: "Decision",
          options: [{ label: "Approve" }, { label: "Reject" }],
        },
      ],
      question: title,
    },
    title,
  });
  return item!.id;
}

export const PULL_REQUEST = {
  identifier: "getsentry/junior#1",
  url: "https://github.com/getsentry/junior/pull/1",
};

export const OTHER_PULL_REQUEST = {
  identifier: "getsentry/junior#2",
  url: "https://github.com/getsentry/junior/pull/2",
};

const MISSING_PULL_REQUEST_NUMBER = "999";
export const MISSING_PULL_REQUEST_URL = `https://github.com/getsentry/junior/pull/${MISSING_PULL_REQUEST_NUMBER}`;

export async function linkGitHub(
  app: AppContext,
  viewer: User,
  login: string,
): Promise<User> {
  await upsertLinkedIdentity(app, app.sql, viewer.id, {
    handle: login,
    kind: "user",
    provider: "github",
    providerSubjectId: `gh-${login}`,
  });
  return (await resolveViewerUserFromSql(app, app.sql.db(), viewer.email))!;
}

export function useGitHubRepository(readers: string[]): void {
  vi.stubEnv("GITHUB_APP_ID", "123");
  vi.stubEnv("GITHUB_INSTALLATION_ID", "456");
  vi.stubEnv(
    "GITHUB_APP_PRIVATE_KEY",
    generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ format: "pem", type: "pkcs1" })
      .toString(),
  );
  const api = "https://api.github.com/repos/getsentry/junior";
  mswServer.use(
    http.get(`${api}/collaborators/:login/permission`, ({ params }) =>
      HttpResponse.json({
        permission: readers.includes(String(params["login"])) ? "read" : "none",
      }),
    ),
    http.get(`${api}/pulls/:number`, ({ params }) =>
      params["number"] === MISSING_PULL_REQUEST_NUMBER
        ? HttpResponse.json({ message: "Not Found" }, { status: 404 })
        : HttpResponse.json({
            html_url: `https://github.com/getsentry/junior/pull/${params["number"]}`,
            merged: false,
            number: Number(params["number"]),
            state: "open",
            title: `Pull request ${params["number"]}`,
          }),
    ),
  );
}

export async function addPullRequestItem(
  app: AppContext,
  conversationId: string,
  assignees: User[],
  title: string,
  url = PULL_REQUEST.url,
): Promise<string> {
  const item = await insertInboxItem(app, app.sql.db(), {
    owner: { id: conversationId, kind: "conversation" },
    assignedToEveryone: false,
    assigneeUserIds: assignees.map((assignee) => assignee.id),
    body: title,
    conversationIds: [conversationId],
    kind: "action",
    nowMs: Date.now(),
    request: {
      fields: [
        {
          id: "decision",
          kind: "choice",
          label: "Decision",
          options: [{ label: "Approve" }, { label: "Reject" }],
        },
      ],
      question: title,
      related: [{ label: "Pull request", url }],
    },
    subject: { id: `review:${url}:${title}`, kind: "question" },
    title,
  });
  return item!.id;
}

export async function addEveryoneItem(
  app: AppContext,
  conversationId: string,
  title: string,
): Promise<string> {
  const item = await insertInboxItem(app, app.sql.db(), {
    subject: { id: title, kind: "question" },
    owner: { id: conversationId, kind: "conversation" },
    assignedToEveryone: true,
    assigneeUserIds: [],
    body: title,
    conversationIds: [conversationId],
    kind: "action",
    nowMs: Date.now(),
    request: {
      fields: [
        {
          id: "decision",
          kind: "choice",
          label: "Decision",
          options: [{ label: "Approve" }, { label: "Reject" }],
        },
      ],
      question: title,
    },
    title,
  });
  return item!.id;
}

export async function addNotice(
  app: AppContext,
  conversationId: string,
  assignees: User[],
  title: string,
): Promise<string> {
  const item = await insertInboxItem(app, app.sql.db(), {
    subject: { id: title, kind: "question" },
    owner: { id: conversationId, kind: "conversation" },
    assignedToEveryone: false,
    assigneeUserIds: assignees.map((assignee) => assignee.id),
    body: title,
    conversationIds: [conversationId],
    kind: "notice",
    nowMs: Date.now(),
    title,
  });
  return item!.id;
}

export function api(
  appContext: AppContext,
  fixture: ThreadFixture,
  viewer: User,
) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: appContext,
      conversationWorkQueue: fixture.queue,
    }),
  );
  const json = async (path: string) =>
    (await app.request(`http://localhost/api${path}`)).json();
  const snoozes = (method: "DELETE" | "POST", body: unknown) =>
    app.request("http://localhost/api/inbox/snoozes", {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method,
    });
  return {
    json,
    request: (path: string, headers?: Record<string, string>) =>
      app.request(`http://localhost/api${path}`, { headers }),
    snooze: (subject: InboxSnoozeSubjectBody, wakeAtMs: number) =>
      snoozes("POST", { ...subject, wakeAt: new Date(wakeAtMs).toISOString() }),
    postSnooze: (body: unknown) => snoozes("POST", body),
    resource: (url: string) =>
      app.request(
        `http://localhost/api/inbox/snoozes/resource?${new URLSearchParams({ url })}`,
      ),
    snoozeOn: (
      subject: InboxSnoozeSubjectBody,
      triggers: {
        eventType: string;
        outcome: "resolve" | "wake";
        resourceUrl?: string;
      }[],
      wakeAtMs?: number,
    ) =>
      snoozes("POST", {
        ...subject,
        triggers,
        wakeAt: wakeAtMs ? new Date(wakeAtMs).toISOString() : undefined,
      }),
    subjects: async () =>
      (
        (await json("/inbox-items?for=viewer")) as {
          items: { subject?: unknown }[];
        }
      ).items.map((item) => item.subject),
    unsnooze: (subject: InboxSnoozeSubjectBody) => snoozes("DELETE", subject),
    wakes: async () =>
      Object.fromEntries(
        (
          (await json("/inbox-items?for=viewer")) as {
            items: { title: string; wake?: unknown }[];
          }
        ).items.map((item) => [item.title, item.wake]),
      ),
    openWoken: (inboxItemIds: string[]) =>
      app.request("http://localhost/api/inbox/snoozes/wakes", {
        body: JSON.stringify({ inboxItemIds }),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      }),
    act: (inboxItemId: string, body: unknown) =>
      app.request(`http://localhost/api/inbox-items/${inboxItemId}/actions`, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    snoozed: async () => ({
      count: (
        (await json("/inbox-items/count?include=snoozed")) as {
          snoozed: number;
        }
      ).snoozed,
      items: (
        (await json("/inbox-items?for=viewer&snoozed=true")) as {
          items: { title: string }[];
        }
      ).items.map((item) => item.title),
    }),
    snoozes: async () =>
      Object.fromEntries(
        (
          (await json("/inbox-items?for=viewer&snoozed=true")) as {
            items: { snoozedByViewer?: unknown; title: string }[];
          }
        ).items.map((item) => [item.title, item.snoozedByViewer]),
      ),
    inbox: async () => ({
      count: ((await json("/inbox-items/count")) as { needsViewer: number })
        .needsViewer,
      inbox: (
        (await json("/inbox-items?for=viewer")) as {
          items: { title: string }[];
        }
      ).items.map((item) => item.title),
      waiting: (
        (await json("/inbox-items/waiting-threads")) as {
          threads: { threadId: string }[];
        }
      ).threads.map((row) => row.threadId),
    }),
    versions: async () =>
      ((await json("/versions")) as { inboxItems: string }).inboxItems,
  };
}

export const NOTHING_SNOOZED = { count: 0, items: [] };
