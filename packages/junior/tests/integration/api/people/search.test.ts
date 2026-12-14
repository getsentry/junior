import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import { peopleSearchReportSchema, userSearchReportSchema } from "@/api/schema";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { getSpaceRoot } from "@/spaces/root";
import { createSpace } from "@/spaces/store";
import { expectSqlBudget } from "../../../fixtures/sql-budget";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

async function signedIn(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return async (query: string, conversationId?: string) => {
    const params = new URLSearchParams({
      q: query,
      ...(conversationId ? { threadId: conversationId } : undefined),
    });
    const response = await app.request(
      `http://localhost/api/people/search?${params}`,
    );
    expect(response.status).toBe(200);
    return peopleSearchReportSchema.parse(await response.json()).people;
  };
}

async function slackPerson(args: {
  email?: string;
  fullName: string;
  teamId?: string;
  userId: string;
}) {
  await resolveActorIdentityId(testApp(), testApp().sql, {
    ...(args.email ? { email: args.email } : undefined),
    fullName: args.fullName,
    platform: "slack",
    teamId: args.teamId ?? "T1",
    userId: args.userId,
  });
}

describe("people search API", () => {
  it("finds Slack people by word prefixes of their name", async () => {
    await slackPerson({
      email: "burak@example.com",
      fullName: "Burak Kaya",
      userId: "UBURAK",
    });
    await slackPerson({
      email: "burak@example.com",
      fullName: "Burak Kaya",
      teamId: "T2",
      userId: "UBURAK2",
    });
    await slackPerson({ fullName: "Bob Builder", userId: "UBOB" });
    await slackPerson({ fullName: "Ana Silva", userId: "UANA" });
    const search = await signedIn("ana@example.com");

    const people = await expectSqlBudget(() => search("bu"), {
      statements: 2,
      serialRounds: 2,
    });
    expect(people.map((person) => person.fullName)).toEqual([
      "Bob Builder",
      "Burak Kaya",
    ]);
    expect(people[0]).toMatchObject({ slackUserId: "UBOB" });
    expect(people[0]).not.toHaveProperty("hasUser");
    expect(people[1]).toMatchObject({ hasUser: true });
    expect((await search("kay")).map((person) => person.fullName)).toEqual([
      "Burak Kaya",
    ]);
    expect(await search("bu ka")).toHaveLength(1);
    expect(await search("silvaa")).toEqual([]);
    expect(await search("&|!")).toEqual([]);
  });

  it("in a Slack conversation, finds only people of its workspace", async () => {
    await slackPerson({ fullName: "Burak Kaya", userId: "UBURAK" });
    await slackPerson({ fullName: "Burak Kaya", teamId: "T2", userId: "UB2" });
    await testApp().stores.conversations.recordActivity({
      conversationId: "slack:C2:1.0",
      destination: { channelId: "C2", platform: "slack", teamId: "T2" },
      nowMs: 1_000,
      source: "internal",
      title: "Second workspace",
      visibility: "public",
    });
    const search = await signedIn("ana@example.com");

    expect(
      (await search("bu", "slack:C2:1.0")).map((person) => person.slackUserId),
    ).toEqual(["UB2"]);
  });
});

async function slackUser(args: {
  email: string;
  fullName: string;
  teamId?: string;
  userId: string;
  userName?: string;
}) {
  await resolveActorIdentityId(testApp(), testApp().sql, {
    email: args.email,
    fullName: args.fullName,
    platform: "slack",
    teamId: args.teamId ?? "T1",
    userId: args.userId,
    ...(args.userName ? { userName: args.userName } : undefined),
  });
}

async function userSearch(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  const request = (params: Record<string, string>) =>
    app.request(
      `http://localhost/api/people/user-search?${new URLSearchParams(params)}`,
    );
  return {
    app,
    request,
    viewer,
    async users(params: Record<string, string>) {
      const response = await request(params);
      expect(response.status).toBe(200);
      return userSearchReportSchema.parse(await response.json()).users;
    },
  };
}

describe("user search API", () => {
  it("ranks exact, then prefix, then substring matches, and returns only picker fields", async () => {
    const viewer = await userSearch("ana@example.com");
    const space = await createSpace(testApp(), {
      creator: viewer.viewer,
      instructions: null,
      name: "Launch",
      visibility: "private",
    });
    const { conversationId: lead } = await getSpaceRoot(testApp(), space.id);
    await slackUser({
      email: "lucas@example.com",
      fullName: "Bob Lucase",
      userId: "ULUCAS",
    });
    await slackUser({
      email: "zed@example.com",
      fullName: "Zed Case",
      userId: "UZED",
    });
    await slackUser({
      email: "casey@example.com",
      fullName: "Casey Nguyen",
      userId: "UCASEY",
      userName: "casey",
    });
    await slackUser({
      email: "c@example.org",
      fullName: "Cora Smith",
      userId: "UCORA",
      userName: "case",
    });
    await slackPerson({ fullName: "Casey Nobody", userId: "UNOBODY" });
    const search = (q: string, extra: Record<string, string> = {}) =>
      viewer.users({ q, threadId: lead, ...extra });

    const ranked = await expectSqlBudget(() => search("case"), {
      statements: 4,
      serialRounds: 4,
    });
    expect(ranked.map((user) => user.fullName)).toEqual([
      "Cora Smith",
      "Casey Nguyen",
      "Zed Case",
      "Bob Lucase",
    ]);
    expect(Object.keys(ranked[1]!).sort()).toEqual([
      "email",
      "fullName",
      "slackUserName",
      "userId",
    ]);
    expect(ranked[1]).toMatchObject({
      email: "casey@example.com",
      slackUserName: "casey",
    });
    expect((await search("example.org")).map((user) => user.fullName)).toEqual([
      "Cora Smith",
    ]);
    expect((await search("@casey")).map((user) => user.fullName)).toEqual([
      "Casey Nguyen",
    ]);
    expect((await search("zed ca")).map((user) => user.fullName)).toEqual([
      "Zed Case",
    ]);
    expect(await search("ana")).toEqual([
      expect.objectContaining({ email: "ana@example.com", isMember: true }),
    ]);
  });

  it("returns ten Users unless asked for fewer, up to a hard cap", async () => {
    const viewer = await userSearch("ana@example.com");
    const space = await createSpace(testApp(), {
      creator: viewer.viewer,
      instructions: null,
      name: "Launch",
      visibility: "public",
    });
    const { conversationId: lead } = await getSpaceRoot(testApp(), space.id);
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        slackUser({
          email: `team${index}@example.com`,
          fullName: `Team ${String(index).padStart(2, "0")}`,
          userId: `UTEAM${index}`,
        }),
      ),
    );

    expect(await viewer.users({ q: "team", threadId: lead })).toHaveLength(10);
    const three = await viewer.users({
      limit: "3",
      q: "team",
      threadId: lead,
    });
    expect(three.map((user) => user.fullName)).toEqual([
      "Team 00",
      "Team 01",
      "Team 02",
    ]);
    const tooMany = await viewer.request({
      limit: "26",
      q: "team",
      threadId: lead,
    });
    expect(tooMany.status).toBe(400);
    expect((await viewer.request({ q: "team" })).status).toBe(400);
  });

  it("finds Users for any place the viewer can read, with or without Slack", async () => {
    const owner = await userSearch("ana@example.com");
    const outsider = await userSearch("ben@example.com");
    const space = await createSpace(testApp(), {
      creator: owner.viewer,
      instructions: null,
      name: "Secret",
      visibility: "private",
    });
    const { conversationId: lead } = await getSpaceRoot(testApp(), space.id);
    await slackUser({
      email: "casey@example.com",
      fullName: "Casey Nguyen",
      userId: "UCASEY",
    });
    await slackUser({
      email: "casey@example.com",
      fullName: "Casey Nguyen",
      teamId: "T2",
      userId: "UCASEY2",
    });
    await slackUser({
      email: "cam@example.com",
      fullName: "Cam Lee",
      userId: "UCAM",
    });
    await testApp().stores.conversations.recordActivity({
      conversationId: "slack:C2:1.0",
      destination: { channelId: "C2", platform: "slack", teamId: "T2" },
      nowMs: 1_000,
      source: "internal",
      title: "Second workspace",
      visibility: "public",
    });
    await testApp().stores.conversations.recordActivity({
      conversationId: "slack:C3:1.0",
      destination: { channelId: "C3", platform: "slack", teamId: "T1" },
      nowMs: 1_000,
      source: "internal",
      title: "Private",
      visibility: "private",
    });

    expect((await outsider.request({ q: "ca", threadId: lead })).status).toBe(
      404,
    );
    expect(
      (await owner.request({ threadId: "slack:C3:1.0", q: "ca" })).status,
    ).toBe(404);
    await resolveViewerUser(testApp(), "carla@example.com");
    const found = await owner.users({
      threadId: "slack:C2:1.0",
      q: "ca",
    });
    expect(found.map((user) => user.email).sort()).toEqual([
      "cam@example.com",
      "carla@example.com",
      "casey@example.com",
    ]);
    const joined = await owner.app.request(
      "http://localhost/api/threads/slack:C2:1.0/participants/me",
      { method: "PUT" },
    );
    expect(joined.status).toBe(200);
    for (const user of found) {
      const invited = await owner.app.request(
        "http://localhost/api/threads/slack:C2:1.0/participants",
        {
          body: JSON.stringify({ userId: user.userId }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );
      expect(await invited.json()).toEqual({ added: true });
    }
    expect(
      (await owner.users({ threadId: "slack:C2:1.0", q: "ca" })).every(
        (user) => user.isMember,
      ),
    ).toBe(true);
  });

  it("requires a signed-in viewer", async () => {
    const app = new Hono<JuniorApiEnv>();
    app.route("/", createJuniorApi({ app: testApp() }));
    const response = await app.request(
      "http://localhost/api/people/user-search?q=ca&threadId=local:web:missing",
    );
    expect(response.status).toBe(401);
  });
});
