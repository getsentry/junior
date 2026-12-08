import { turnBehavior } from "@/conversations/kind-behavior";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createLocalSource, type Identity } from "@sentry/junior-plugin-api";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import {
  CONVERSATION_VERSION_HEADER,
  conversationDetailReportSchema,
  conversationFeedSchema,
} from "@/api/schema";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { createJoinConversationTool } from "@/chat/tools/join-conversation";
import { createLeaveConversationTool } from "@/chat/tools/leave-conversation";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { createConversationWorkQueueTestAdapter } from "../../../fixtures/conversation-work";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

const rootTurnTools = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

// The contract is the comment at the top of
// `src/conversations/participation.ts`. Each test is one of its
// scenarios. Tests go through the public API, the agent tool, and stored
// Slack Turns only, so storage can change without test changes.

const CONVERSATION_ID = "slack:C1:participation";
let nowMs = 1_000;

/** The Slack user id of a test person, such as `UANA`. */
function slackUserId(name: string): string {
  return `U${name.toUpperCase()}`;
}

/** A dashboard viewer who is also a Slack user, by default in workspace T1. */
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
      conversationWorkQueue: createConversationWorkQueueTestAdapter(),
    }),
  );
  const api = (path: string, init?: RequestInit) =>
    app.request(`http://localhost/api/conversations${path}`, init);
  const patch = (path: string, body: unknown) =>
    api(path, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    });
  return {
    identityId: identityId!,
    viewer,
    /** Call the Conversations API as this person. */
    api,
    async feedRows(query = "") {
      const response = await api(query);
      expect(response.status).toBe(200);
      return conversationFeedSchema.parse(await response.json()).conversations;
    },
    async feed(query = "") {
      return (await this.feedRows(query)).map(
        (conversation) => conversation.conversationId,
      );
    },
    async open() {
      const response = await api(`/${CONVERSATION_ID}`);
      expect(response.status).toBe(200);
      return conversationDetailReportSchema.parse(await response.json());
    },
    /** Invite a person by their User id. Returns the response. */
    async invite(invitee: { viewer: { id: string } }) {
      return await api(`/${CONVERSATION_ID}/participants`, {
        body: JSON.stringify({ userId: invitee.viewer.id }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
    },
    /** Send a dashboard Message. */
    async post(message: string) {
      nowMs += 1_000;
      const response = await api(`/${CONVERSATION_ID}/messages`, {
        body: JSON.stringify({ idempotencyKey: `post-${nowMs}`, message }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(response.status).toBe(200);
    },
    async pin() {
      const response = await patch(`/${CONVERSATION_ID}/pin`, {
        pinned: true,
      });
      expect(response.status).toBe(200);
    },
    async restore() {
      const response = await api("/archive", {
        body: JSON.stringify({
          archived: false,
          conversations: [
            {
              conversationId: CONVERSATION_ID,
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
      const response = await api(`/${CONVERSATION_ID}/participants/me`, {
        method: "PUT",
      });
      expect(response.status).toBe(200);
    },
    async leave() {
      const response = await api(`/${CONVERSATION_ID}/participants/me`, {
        method: "DELETE",
      });
      expect(response.status).toBe(200);
    },
  };
}

type Person = Awaited<ReturnType<typeof person>>;

/** Call an agent tool in a Turn that `actor` started in this Conversation. */
async function agentJoinsOrLeaves(actor: Person, joined: boolean) {
  const identity: Identity = {
    id: actor.identityId,
    provider: "slack",
    providerSubjectId: actor.identityId,
  };
  const context = {
    app: testApp(),
    turnTools: rootTurnTools,
    conversationId: CONVERSATION_ID,
    destination: { platform: "local", conversationId: CONVERSATION_ID },
    egress: { fetch: async () => new Response("ok") },
    resolveActorIdentity: async () => ({ identity, user: actor.viewer }),
    source: createLocalSource(CONVERSATION_ID),
    workspace: {} as ToolRuntimeContext["workspace"],
  } as ToolRuntimeContext;
  const tool = joined
    ? createJoinConversationTool(context)
    : createLeaveConversationTool(context);
  if (!tool.execute || !tool.prepareArguments) {
    throw new Error("the join or leave tool is missing");
  }
  return await tool.execute(tool.prepareArguments({}), {});
}

/** Store one Slack Message from the person, and a Turn that reads it. */
async function say(someone: Person, mentionsJunior: boolean, text?: string) {
  nowMs += 1_000;
  const messageId = `message-${nowMs}`;
  await testApp().stores.events.append(CONVERSATION_ID, [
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
}

/** Given Ana and Ben both mentioned Junior in one Slack thread. */
async function sharedThread(
  starter?: string,
  visibility: "private" | "public" = "public",
) {
  // The starter's Slack actor has no email, so no User exists yet and they
  // get no participant row. `person(starter)` links a User later.
  await testApp().stores.conversations.recordActivity({
    ...(starter
      ? {
          actor: {
            platform: "slack" as const,
            slackUserId: slackUserId(starter),
            teamId: "T1",
          },
        }
      : undefined),
    conversationId: CONVERSATION_ID,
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
  expect(await ana.feed()).toEqual([CONVERSATION_ID]);
  expect(await ben.feed()).toEqual([CONVERSATION_ID]);
  return { ana, ben };
}

describe("conversation Join and Leave", () => {
  it("leaving a Slack conversation removes it from only your feed, and you keep access", async () => {
    const { ana, ben } = await sharedThread();

    await ana.leave();

    expect(await ana.feed()).toEqual([]);
    // A row of your active feed says that you joined, so its menu offers
    // Leave before the detail loads. A search row does not know.
    expect(await ben.feedRows()).toMatchObject([{ joined: true }]);
    expect(await ana.open()).toMatchObject({ joined: false });
    const [searched] = await ana.feedRows("?q=shared");
    expect(searched?.conversationId).toBe(CONVERSATION_ID);
    expect(searched).not.toHaveProperty("joined");
  });

  it("stays out of your feed until you address Junior again", async () => {
    const { ana, ben } = await sharedThread();
    await ana.leave();

    await say(ben, true);
    await say(ana, false);
    expect(await ana.feed()).toEqual([]);

    await say(ana, true);
    expect(await ana.feed()).toEqual([CONVERSATION_ID]);
    expect(await ana.open()).toMatchObject({ joined: true });
  });

  it("pin and join also bring it back, and leave drops the pin", async () => {
    const { ana } = await sharedThread();
    await ana.pin();

    await ana.leave();
    expect((await ana.open()).pinnedAt).toBeFalsy();
    await ana.pin();
    expect(await ana.feed()).toEqual([CONVERSATION_ID]);

    await ana.leave();
    await ana.join();
    expect(await ana.feed()).toEqual([CONVERSATION_ID]);
  });

  it("the last joined Participant leaving archives it for everyone", async () => {
    const { ana, ben } = await sharedThread();

    await ana.leave();
    expect((await ben.open()).archivedAt).toBeFalsy();
    await ben.leave();
    expect((await ana.open()).archivedAt).toEqual(expect.any(String));
    expect(await ana.feed("?status=archived")).toEqual([CONVERSATION_ID]);
  });

  it("the person who started it counts as joined before they post", async () => {
    const { ana, ben } = await sharedThread("cleo");
    const cleo = await person("cleo");
    expect(await cleo.feed()).toEqual([CONVERSATION_ID]);

    await ana.leave();
    await ben.leave();
    expect((await cleo.open()).archivedAt).toBeFalsy();
    expect(await cleo.feed()).toEqual([CONVERSATION_ID]);
  });

  it("the agent tool changes only the person who started the Turn", async () => {
    const { ana, ben } = await sharedThread();
    const cleo = await person("cleo");

    await agentJoinsOrLeaves(ana, false);
    expect(await ana.feed()).toEqual([]);
    expect(await ben.feed()).toEqual([CONVERSATION_ID]);

    await agentJoinsOrLeaves(ana, true);
    expect(await ana.feed()).toEqual([CONVERSATION_ID]);
    await expect(agentJoinsOrLeaves(cleo, false)).rejects.toBeInstanceOf(
      ToolInputError,
    );
  });

  it("whoever restores an archived conversation joins it again", async () => {
    const { ana, ben } = await sharedThread();
    await ana.leave();
    await ben.leave();

    // A Message that does not address Junior still restores the archive.
    await say(ben, false);
    expect(await ben.feed()).toEqual([CONVERSATION_ID]);
    expect(await ana.feed()).toEqual([]);

    await ben.leave();
    await ana.restore();
    expect(await ana.feed()).toEqual([CONVERSATION_ID]);
  });

  it("Invite adds a mentioned person to the feed of a public conversation", async () => {
    const { ana, ben } = await sharedThread();
    const cleo = await person("cleo");
    expect(await cleo.feed()).toEqual([]);

    const invited = await ana.invite(cleo);
    expect(invited.status).toBe(200);
    expect(await invited.json()).toEqual({ added: true });
    expect(await cleo.feed()).toEqual([CONVERSATION_ID]);
    expect(await cleo.open()).toMatchObject({ joined: true });

    // An existing Participant keeps their own choice to leave.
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
    expect(await dana.feed()).toEqual([CONVERSATION_ID]);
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
    expect(await dana.feed()).toEqual([CONVERSATION_ID]);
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

/** Ana starts a private dashboard Conversation and is its only Participant. */
async function privateDashboardConversation() {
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
  const { conversationId } = (await response.json()) as {
    conversationId: string;
  };
  const path = `/${encodeURIComponent(conversationId)}`;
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
      return conversationDetailReportSchema.parse(await response.json());
    },
    /** The version token that this person's detail polls compare. */
    version: async () =>
      (await someone.api(path)).headers.get(CONVERSATION_VERSION_HEADER),
    /** Whether this person can read the Conversation's private content. */
    reads: async () => {
      const detail = await as(someone).open();
      return detail.eventHistory.status !== "redacted";
    },
  });
  return { ana, as, conversationId };
}

describe("private conversation membership", () => {
  it("any Participant can Invite a person, which shares it", async () => {
    const { ana, as } = await privateDashboardConversation();
    const ben = await person("ben");
    const cleo = await person("cleo");
    expect(await as(ben).reads()).toBe(false);
    expect(await as(ana).open()).toMatchObject({
      canInvite: true,
      leaveEndsAccess: true,
    });

    // Someone outside cannot add themselves or anyone else.
    expect((await as(ben).invite(cleo)).status).toBe(404);

    const before = await as(ana).version();
    expect(await (await as(ana).invite(ben)).json()).toEqual({
      added: true,
    });
    expect(await as(ben).reads()).toBe(true);
    // Ana's open page polls the version, and the Participants changed.
    expect(await as(ana).version()).not.toBe(before);
    expect(await (await as(ben).invite(cleo)).json()).toEqual({
      added: true,
    });
    expect(await as(cleo).reads()).toBe(true);
  });

  it("a Participant leaves on their own and loses access", async () => {
    const { ana, as } = await privateDashboardConversation();
    const ben = await person("ben");
    await as(ana).invite(ben);

    // Nobody can remove another person: leave acts only on the caller.
    expect((await as(ben).leave()).status).toBe(200);
    expect(await as(ben).reads()).toBe(false);
    expect((await as(ben).leave()).status).toBe(404);
    expect(await as(ana).reads()).toBe(true);
  });

  it("the person who started it stays out after they leave", async () => {
    const { ana, as, conversationId } = await privateDashboardConversation();
    const ben = await person("ben");
    await as(ana).invite(ben);
    expect((await as(ana).leave()).status).toBe(200);

    // A later Turn writes the root again.
    await testApp().stores.conversations.recordActivity({
      conversationId,
    });
    expect(await as(ana).reads()).toBe(false);
    expect(await as(ben).reads()).toBe(true);
  });

  it("the last joined Participant leaving archives it for everyone", async () => {
    const { ana, as } = await privateDashboardConversation();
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
    const { ana, as, conversationId } = await privateDashboardConversation();
    const ben = await person("ben");
    const response = await ana.api(
      `/${encodeURIComponent(conversationId)}/messages`,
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
    const left = await ana.api(`/${CONVERSATION_ID}/participants/me`, {
      method: "DELETE",
    });
    expect(left.status).toBe(200);

    // It stays public, so Ana can still find it and join again.
    expect(await ana.feed()).toEqual([]);
    expect(await ben.feed()).toEqual([CONVERSATION_ID]);
    expect(await ana.feed("?q=shared")).toEqual([CONVERSATION_ID]);
    await ana.join();
    expect(await ana.feed()).toEqual([CONVERSATION_ID]);
  });
});
