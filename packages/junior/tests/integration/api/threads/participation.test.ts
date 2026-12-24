import { recordInputParticipants } from "@/threads/sql/history";
import { turnBehavior } from "@/threads/kind-behavior";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createLocalSource, type Identity } from "@sentry/junior-plugin-api";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/operations/route-env";
import {
  THREAD_VERSION_HEADER,
  threadDetailReportSchema,
  threadFeedSchema,
} from "@/api/schema";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { joinThreadOperation } from "@/threads/operations/join-thread";
import { leaveThreadOperation } from "@/threads/operations/leave-thread";
import { useAcceptingQueue } from "../../../fixtures/accepting-queue";
import { useAppContext } from "../../../fixtures/app-context";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const THREAD_ID = "slack:C1:participation";
let nowMs = 1_000;

function slackUserId(name: string): string {
  return `U${name.toUpperCase()}`;
}

async function person(name: string, teamId = "T1") {
  const email = `${name}@example.com`;
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const identityId = await resolveActorIdentityId(testApp(), testApp().sql, {
    email,
    platform: "slack",
    teamId,
    userId: slackUserId(name),
  });
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: testApp(),
    }),
  );
  const api = (path: string, init?: RequestInit) =>
    app.request(`http://localhost/api/threads${path}`, init);
  const patch = (path: string, body: unknown) =>
    api(path, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    });
  return {
    identityId: identityId!,
    viewer,
    api,
    async feedRows(query = "") {
      const response = await api(query);
      expect(response.status).toBe(200);
      return threadFeedSchema.parse(await response.json()).threads;
    },
    async feed(query = "") {
      return (await this.feedRows(query)).map((thread) => thread.threadId);
    },
    async open() {
      const response = await api(`/${THREAD_ID}`);
      expect(response.status).toBe(200);
      return threadDetailReportSchema.parse(await response.json());
    },
    async invite(invitee: { viewer: { id: string } }) {
      return await api(`/${THREAD_ID}/participants`, {
        body: JSON.stringify({ userId: invitee.viewer.id }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
    },
    async post(message: string) {
      nowMs += 1_000;
      const response = await api(`/${THREAD_ID}/messages`, {
        body: JSON.stringify({ idempotencyKey: `post-${nowMs}`, message }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(response.status).toBe(200);
    },
    async pin() {
      const response = await patch(`/${THREAD_ID}/pin`, {
        pinned: true,
      });
      expect(response.status).toBe(200);
    },
    async restore() {
      const response = await api("/archive", {
        body: JSON.stringify({
          archived: false,
          threads: [
            {
              threadId: THREAD_ID,
              lastSeenAt: new Date(nowMs).toISOString(),
            },
          ],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(response.status).toBe(200);
    },
    async join() {
      const response = await api(`/${THREAD_ID}/participants/me`, {
        method: "PUT",
      });
      expect(response.status).toBe(200);
    },
    async leave() {
      const response = await api(`/${THREAD_ID}/participants/me`, {
        method: "DELETE",
      });
      expect(response.status).toBe(200);
    },
  };
}

type Person = Awaited<ReturnType<typeof person>>;

async function agentJoinsOrLeaves(actor: Person, joined: boolean) {
  const identity: Identity = {
    id: actor.identityId,
    provider: "slack",
    providerSubjectId: actor.identityId,
  };
  const context = {
    app: testApp(),
    turnTools: rootTurnTools,
    threadId: THREAD_ID,
    destination: { platform: "local", threadId: THREAD_ID },
    egress: { fetch: async () => new Response("ok") },
    resolveActorIdentity: async () => ({ identity, user: actor.viewer }),
    source: createLocalSource(THREAD_ID),
    workspace: {} as ToolRuntimeContext["workspace"],
  } as ToolRuntimeContext;
  const tool = createAgentOperationTool(
    joined ? joinThreadOperation : leaveThreadOperation,
    context,
  );
  if (!tool.execute || !tool.prepareArguments) {
    throw new Error("the join or leave tool is missing");
  }
  return await tool.execute(tool.prepareArguments({}), {});
}

async function say(someone: Person, mentionsJunior: boolean, text?: string) {
  nowMs += 1_000;
  const messageId = `message-${nowMs}`;
  await testApp().stores.events.append(THREAD_ID, [
    {
      createdAtMs: nowMs,
      data: {
        authorIdentityId: someone.identityId,
        messageId,
        meta: { explicitMention: mentionsJunior, source: "slack" },
        role: "user",
        text: text ?? messageId,
        type: "message",
      },
      idempotencyKey: `message:${messageId}`,
    },
    {
      createdAtMs: nowMs + 1,
      data: {
        inputMessageIds: [messageId],
        surface: "slack",
        turnId: `turn-${messageId}`,
        type: "turn_started",
      },
      idempotencyKey: `turn:${messageId}:started`,
    },
  ]);
  await recordInputParticipants(testApp().sql, THREAD_ID, [messageId]);
}

async function sharedThread(
  starter?: string,
  visibility: "private" | "public" = "public",
) {
  await testApp().stores.threads.recordActivity({
    ...(starter
      ? {
          actor: {
            platform: "slack" as const,
            slackUserId: slackUserId(starter),
            teamId: "T1",
          },
        }
      : undefined),
    threadId: THREAD_ID,
    destination: { channelId: "C1", platform: "slack", teamId: "T1" },
    nowMs,
    source: "internal",
    title: "Shared thread",
    visibility,
  });
  const ana = await person("ana");
  const ben = await person("ben");
  await say(ana, true);
  await say(ben, true);
  expect(await ana.feed()).toEqual([THREAD_ID]);
  expect(await ben.feed()).toEqual([THREAD_ID]);
  return { ana, ben };
}

describe("conversation Join and Leave", () => {
  it("leaving a Slack conversation removes it from only your feed, and you keep access", async () => {
    const { ana, ben } = await sharedThread();

    await ana.leave();

    expect(await ana.feed()).toEqual([]);
    expect(await ben.feedRows()).toMatchObject([{ joined: true }]);
    expect(await ana.open()).toMatchObject({ joined: false });
    const [searched] = await ana.feedRows("?q=shared");
    expect(searched?.threadId).toBe(THREAD_ID);
    expect(searched).not.toHaveProperty("joined");
  });

  it("stays out of your feed until you address Junior again", async () => {
    const { ana, ben } = await sharedThread();
    await ana.leave();

    await say(ben, true);
    await say(ana, false);
    expect(await ana.feed()).toEqual([]);

    await say(ana, true);
    expect(await ana.feed()).toEqual([THREAD_ID]);
    expect(await ana.open()).toMatchObject({ joined: true });
  });

  it("pin and join also bring it back, and leave drops the pin", async () => {
    const { ana } = await sharedThread();
    await ana.pin();

    await ana.leave();
    expect((await ana.open()).pinnedAt).toBeFalsy();
    await ana.pin();
    expect(await ana.feed()).toEqual([THREAD_ID]);

    await ana.leave();
    await ana.join();
    expect(await ana.feed()).toEqual([THREAD_ID]);
  });

  it("the last joined Participant leaving archives it for everyone", async () => {
    const { ana, ben } = await sharedThread();

    await ana.leave();
    expect((await ben.open()).archivedAt).toBeFalsy();
    await ben.leave();
    expect((await ana.open()).archivedAt).toEqual(expect.any(String));
    expect(await ana.feed("?status=archived")).toEqual([THREAD_ID]);
  });

  it("the person who started it counts as joined before they post", async () => {
    const { ana, ben } = await sharedThread("cleo");
    const cleo = await person("cleo");
    expect(await cleo.feed()).toEqual([THREAD_ID]);

    await ana.leave();
    await ben.leave();
    expect((await cleo.open()).archivedAt).toBeFalsy();
    expect(await cleo.feed()).toEqual([THREAD_ID]);
  });

  it("the agent tool changes only the person who started the Turn", async () => {
    const { ana, ben } = await sharedThread();
    const cleo = await person("cleo");

    await agentJoinsOrLeaves(ana, false);
    expect(await ana.feed()).toEqual([]);
    expect(await ben.feed()).toEqual([THREAD_ID]);

    await agentJoinsOrLeaves(ana, true);
    expect(await ana.feed()).toEqual([THREAD_ID]);
    await expect(agentJoinsOrLeaves(cleo, false)).rejects.toBeInstanceOf(
      ToolInputError,
    );
  });

  it("whoever restores an archived conversation joins it again", async () => {
    const { ana, ben } = await sharedThread();
    await ana.leave();
    await ben.leave();

    await say(ben, false);
    expect(await ben.feed()).toEqual([THREAD_ID]);
    expect(await ana.feed()).toEqual([]);

    await ben.leave();
    await ana.restore();
    expect(await ana.feed()).toEqual([THREAD_ID]);
  });

  it("Invite adds a mentioned person to the feed of a public conversation", async () => {
    const { ana, ben } = await sharedThread();
    const cleo = await person("cleo");
    expect(await cleo.feed()).toEqual([]);

    const invited = await ana.invite(cleo);
    expect(invited.status).toBe(200);
    expect(await invited.json()).toEqual({ added: true });
    expect(await cleo.feed()).toEqual([THREAD_ID]);
    expect(await cleo.open()).toMatchObject({ joined: true });

    await ben.leave();
    expect(await (await ana.invite(ben)).json()).toEqual({
      added: false,
    });
    expect(await ben.feed()).toEqual([]);
  });

  it("only a Participant may Invite: a reader of a public conversation Joins first", async () => {
    await sharedThread();
    const cleo = await person("cleo");
    const dana = await person("dana");

    const refused = await cleo.invite(dana);
    expect(refused.status).toBe(403);
    expect(await dana.feed()).toEqual([]);

    await cleo.join();
    expect(await (await cleo.invite(dana)).json()).toEqual({ added: true });
    expect(await dana.feed()).toEqual([THREAD_ID]);
  });

  it("a Message that mentions a person adds nobody: only Invite does", async () => {
    const { ana } = await sharedThread();
    const cleo = await person("cleo");

    await ana.post(`<@${slackUserId("cleo")}> look`);
    await say(ana, true, `<@${slackUserId("cleo")}> look`);
    expect(await cleo.feed()).toEqual([]);
  });

  it("a Message in a private conversation adds nobody it mentions", async () => {
    const { ana } = await sharedThread(undefined, "private");
    const cleo = await person("cleo");

    await ana.post(`<@${slackUserId("cleo")}> look`);
    await say(ana, true, `<@${slackUserId("cleo")}> look`);
    expect(await cleo.feed("?q=shared")).toEqual([]);
  });

  it("Invite on a Slack-backed private conversation is refused and shares nothing", async () => {
    const { ana } = await sharedThread(undefined, "private");
    const cleo = await person("cleo");

    const invited = await ana.invite(cleo);
    expect(invited.status).toBe(404);
    expect(await cleo.feed()).toEqual([]);
    expect(await cleo.feed("?q=shared")).toEqual([]);
  });

  it("Invite adds any User, in another Slack workspace or with no Slack account", async () => {
    const { ana } = await sharedThread();
    const dana = await person("dana", "T2");
    const eve = await resolveViewerUser(testApp(), "eve@example.com");

    expect(await (await ana.invite(dana)).json()).toEqual({ added: true });
    expect(await dana.feed()).toEqual([THREAD_ID]);
    expect(await (await ana.invite({ viewer: eve! })).json()).toEqual({
      added: true,
    });
    expect((await ana.invite({ viewer: { id: "missing-user" } })).status).toBe(
      404,
    );
  });

  it("Invite on an archived conversation is refused", async () => {
    const { ana, ben } = await sharedThread();
    const cleo = await person("cleo");
    await ana.leave();
    await ben.leave();

    expect((await ana.invite(cleo)).status).toBe(409);
    expect(await cleo.feed("?status=archived")).toEqual([]);
  });
});

async function privateDashboardThread() {
  const ana = await person("ana");
  const response = await ana.api("", {
    body: JSON.stringify({
      idempotencyKey: "private-start",
      message: "Private plan",
      title: "Private plan",
      visibility: "private",
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  expect(response.status).toBe(200);
  const { threadId } = (await response.json()) as {
    threadId: string;
  };
  const path = `/${encodeURIComponent(threadId)}`;
  const as = (someone: Person) => ({
    invite: (invitee: Person) =>
      someone.api(`${path}/participants`, {
        body: JSON.stringify({ userId: invitee.viewer.id }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    leave: () => someone.api(`${path}/participants/me`, { method: "DELETE" }),
    open: async () => {
      const response = await someone.api(path);
      expect(response.status).toBe(200);
      return threadDetailReportSchema.parse(await response.json());
    },
    version: async () =>
      (await someone.api(path)).headers.get(THREAD_VERSION_HEADER),
    reads: async () => {
      const detail = await as(someone).open();
      return detail.eventHistory.status !== "redacted";
    },
  });
  return { ana, as, threadId };
}

describe("private conversation membership", () => {
  it("any Participant can Invite a person, which shares it", async () => {
    const { ana, as } = await privateDashboardThread();
    const ben = await person("ben");
    const cleo = await person("cleo");
    expect(await as(ben).reads()).toBe(false);
    expect(await as(ana).open()).toMatchObject({
      canInvite: true,
      leaveEndsAccess: true,
    });

    expect((await as(ben).invite(cleo)).status).toBe(404);

    const before = await as(ana).version();
    expect(await (await as(ana).invite(ben)).json()).toEqual({
      added: true,
    });
    expect(await as(ben).reads()).toBe(true);
    expect(await as(ana).version()).not.toBe(before);
    expect(await (await as(ben).invite(cleo)).json()).toEqual({
      added: true,
    });
    expect(await as(cleo).reads()).toBe(true);
  });

  it("a Participant leaves on their own and loses access", async () => {
    const { ana, as } = await privateDashboardThread();
    const ben = await person("ben");
    await as(ana).invite(ben);

    expect((await as(ben).leave()).status).toBe(200);
    expect(await as(ben).reads()).toBe(false);
    expect((await as(ben).leave()).status).toBe(404);
    expect(await as(ana).reads()).toBe(true);
  });

  it("the person who started it stays out after they leave", async () => {
    const { ana, as, threadId } = await privateDashboardThread();
    const ben = await person("ben");
    await as(ana).invite(ben);
    expect((await as(ana).leave()).status).toBe(200);

    await testApp().stores.threads.recordActivity({
      threadId,
    });
    expect(await as(ana).reads()).toBe(false);
    expect(await as(ben).reads()).toBe(true);
  });

  it("the last joined Participant leaving archives it for everyone", async () => {
    const { ana, as } = await privateDashboardThread();
    const ben = await person("ben");
    await as(ana).invite(ben);
    const benLeft = await as(ben).leave();
    expect(await benLeft.json()).toEqual({ archivedAt: null });

    const left = await as(ana).leave();
    expect(left.status).toBe(200);
    expect(
      ((await left.json()) as { archivedAt: string | null }).archivedAt,
    ).not.toBeNull();
  });

  it("a mention in a private Message adds nobody: only Invite shares it", async () => {
    const { ana, as, threadId } = await privateDashboardThread();
    const ben = await person("ben");
    const response = await ana.api(
      `/${encodeURIComponent(threadId)}/messages`,
      {
        body: JSON.stringify({
          idempotencyKey: "private-mention",
          message: `<@${slackUserId("ben")}> look`,
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(response.status).toBe(200);
    expect(await as(ben).reads()).toBe(false);
  });

  it("Leave on a public conversation only takes it out of your feed", async () => {
    const { ana, ben } = await sharedThread();
    expect(await ana.open()).not.toHaveProperty("leaveEndsAccess");
    const left = await ana.api(`/${THREAD_ID}/participants/me`, {
      method: "DELETE",
    });
    expect(left.status).toBe(200);

    expect(await ana.feed()).toEqual([]);
    expect(await ben.feed()).toEqual([THREAD_ID]);
    expect(await ana.feed("?q=shared")).toEqual([THREAD_ID]);
    await ana.join();
    expect(await ana.feed()).toEqual([THREAD_ID]);
  });
});
