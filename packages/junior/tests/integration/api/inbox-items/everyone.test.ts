import { user } from "../../../fixtures/slack-viewer";
import type { User } from "@sentry/junior-plugin-api";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { createAskUserQuestionTool } from "@/inbox/tools/ask-user-question";
import { createUpdateInboxItemTool } from "@/inbox/tools/update";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { getSpaceRoot } from "@/chat/spaces/root";
import { createSpace } from "@/chat/spaces/store";
import { leaveConversation } from "@/conversations/participation";
import { juniorConversationParticipants, juniorIdentities } from "@/db/schema";
import { getInboxItem, insertInboxItem, takeInboxItem } from "@/inbox/store";
import { sendInboxItemMessages } from "@/inbox/messages";
import { loadTurnConversationNotes } from "@/conversations/notes";
import { createTurnLifecycle } from "@/conversations/turn-lifecycle";
import { and, eq } from "drizzle-orm";
import { buildSlackInboxItemCard } from "@/chat/slack/inbox-item-card";
import {
  createConversationFixture,
  type ConversationFixture,
} from "../../../fixtures/conversation";
import { useAppContext } from "../../../fixtures/app-context";
import {
  REQUEST,
  addItem,
  inboxItemsApi,
  pendingMessages,
  savedChanges,
  slackConversation,
} from "./fixture";

const testApp = useAppContext();

const CONVERSATION_ID = "slack:CPUB:1.000001";
const CLI_CONVERSATION_ID = "local:cli:inbox-items";

function api(fixture: ConversationFixture, viewer: User) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: testApp(),
      conversationWorkQueue: fixture.queue,
    }),
  );
  return async (path: string) =>
    await (await app.request(`http://localhost/api/inbox-items${path}`)).json();
}

async function addAsk(input: {
  assigneeUserIds: string[];
  key: string;
  nowMs: number;
}): Promise<string> {
  const created = await insertInboxItem(testApp(), testApp().sql.db(), {
    owner: { id: CONVERSATION_ID, kind: "conversation" },
    assignedToEveryone: false,
    assigneeUserIds: input.assigneeUserIds,
    body: "It waits on a person.",
    conversationIds: [CONVERSATION_ID],
    subject: { id: input.key, kind: "question" },
    kind: "action",
    nowMs: input.nowMs,
    request: {
      fields: [
        {
          id: "decision",
          kind: "choice",
          label: "Decision",
          options: [{ label: "Approve" }, { label: "Reject" }],
        },
      ],
      question: "Approve or reject this entry?",
    },
    title: `Ask ${input.key}`,
  });
  if (!created) throw new Error(`ask ${input.key} was not added`);
  return created.id;
}

describe("inbox item with no assignees", () => {
  it("is up for grabs like an item for Everyone, so To do and its count match", async () => {
    const fixture = await createConversationFixture(testApp());
    const nowMs = Date.parse("2026-10-01T12:00:00.000Z");
    await testApp().stores.conversations.recordActivity({
      conversationId: CONVERSATION_ID,
      destination: { platform: "slack", teamId: "T123", channelId: "CPUB" },
      nowMs,
      source: "slack",
      visibility: "public",
    });
    const ana = await user(testApp(), "ana@example.com");
    const unassigned = await addAsk({ assigneeUserIds: [], key: "a", nowMs });
    const anasAsk = await addAsk({
      assigneeUserIds: [ana.id],
      key: "b",
      nowMs: nowMs + 1_000,
    });

    // The list that the dashboard reads. To do holds the asks that are not
    // for Everyone; Up for grabs holds the rest.
    const list = await api(fixture, ana)("?for=viewer&sort=waiting");
    expect(list.items).toMatchObject([
      { id: anasAsk, assignedToEveryone: false, canAct: true },
      { id: unassigned, assignedToEveryone: true, canAct: true, canTake: true },
    ]);
    const todo = list.items.filter(
      (item: { assignedToEveryone: boolean }) => !item.assignedToEveryone,
    );
    const count = await api(fixture, ana)("/count");
    expect(count).toMatchObject({ needsViewer: 1 });
    expect(todo).toHaveLength(count.needsViewer);
    expect(await api(fixture, ana)("/waiting-conversations")).toMatchObject({
      conversations: [{ items: [{ title: "Ask b" }] }],
    });

    // Everyone stays in the owner's workspace: a person of another
    // workspace does not get these items in their Inbox.
    const carl = await user(testApp(), "carl@example.com", "T999");
    expect(
      (await api(fixture, carl)("?for=viewer&sort=waiting")).items,
    ).toEqual([]);

    // Its Slack card names Everyone, as the card of an item for Everyone does.
    const item = await getInboxItem(testApp().sql.db(), unassigned);
    if (!item) throw new Error("the ask is missing");
    expect(
      buildSlackInboxItemCard(testApp(), item, undefined).blocks[1],
    ).toMatchObject({
      elements: expect.arrayContaining([
        { type: "mrkdwn", text: "For Everyone" },
      ]),
    });
  });
});

describe("inbox item in a private Conversation", () => {
  it("cannot go to Everyone yet, and is only for the people who can see the Conversation", async () => {
    const fixture = await createConversationFixture(testApp());
    const privateId = "slack:CPRIV:1.000001";
    await testApp().stores.conversations.recordActivity({
      conversationId: privateId,
      destination: { platform: "slack", teamId: "T123", channelId: "CPRIV" },
      nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
      source: "slack",
      visibility: "private",
    });
    const ana = await user(testApp(), "ana@example.com");
    const ben = await user(testApp(), "ben@example.com");
    // Ana takes part in the private Conversation. Ben does not.
    await testApp()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: new Date("2026-10-01T12:00:00.000Z"),
        rootConversationId: privateId,
        userId: ana.id,
      });
    const context = {
      app: testApp(),
      conversationId: privateId,
      resolveActorIdentity: async () => ({
        identity: { id: `identity:${ana.id}` } as any,
        user: ana,
      }),
      source: { kind: "slack" } as any,
    };
    const services = createSlackInboxItemToolServices(
      testApp(),
      () => fixture.queue,
    );
    const add = createAskUserQuestionTool(context, services) as any;
    const update = createUpdateInboxItemTool(context, services) as any;
    const ask = () =>
      add.execute(
        add.prepareArguments({
          questions: [
            {
              question: "Which day should the deploy roll out?",
              header: "Day",
              options: [
                { label: "Monday", description: "Start of the week." },
                { label: "Tuesday", description: "After the sync." },
              ],
            },
          ],
        }),
        {} as any,
      );
    const added = await ask();
    expect(added.item).toMatchObject({ visibility: "private" });
    // The old visibility check stays for the release before this one, so a
    // private item cannot go to Everyone yet.
    await expect(
      update.execute(
        update.prepareArguments({ id: added.item.id, assignees: ["everyone"] }),
        {} as any,
      ),
    ).rejects.toThrow("cannot be assigned to Everyone");

    // The item goes to Ana, who asked.
    const anas = await api(fixture, ana)("?for=viewer&sort=waiting");
    expect(anas.items).toMatchObject([{ id: added.item.id, canAct: true }]);
    expect(await api(fixture, ana)(`/${added.item.id}`)).toMatchObject({
      id: added.item.id,
      canAct: true,
    });
    // Ben cannot see the Conversation, so the item is not for him.
    expect((await api(fixture, ben)("?for=viewer&sort=waiting")).items).toEqual(
      [],
    );
    expect((await api(fixture, ben)(`/${added.item.id}`)).id).toBeUndefined();
  });
});

describe("inbox item in a private Space", () => {
  it("is up for grabs for the Space's members, not for a member who left it", async () => {
    const fixture = await createConversationFixture(testApp());
    const nowMs = Date.parse("2026-10-01T12:00:00.000Z");
    const ana = await user(testApp(), "ana@example.com");
    const ben = await user(testApp(), "ben@example.com");
    const cy = await user(testApp(), "cy@example.com");
    // Ana's private Space has Cy as a member. Ben joined it and left.
    const space = await createSpace(testApp(), {
      creator: ana,
      instructions: null,
      name: "Launch",
      visibility: "private",
    });
    const lead = await getSpaceRoot(testApp(), space.id);
    const privateId = lead.conversationId;
    // A Space's members are its Lead's Participants.
    await testApp()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values(
        [cy, ben].map((member) => ({
          lastMessageAt: new Date(nowMs),
          rootConversationId: privateId,
          userId: member.id,
        })),
      );
    await leaveConversation(testApp(), ben, privateId);
    const created = await insertInboxItem(testApp(), testApp().sql.db(), {
      owner: { id: privateId, kind: "conversation" },
      assignedToEveryone: false,
      assigneeUserIds: [],
      body: "It waits on a person.",
      conversationIds: [privateId],
      subject: { id: "space-ask", kind: "question" },
      kind: "notice",
      nowMs,
      title: "Launch notes",
    });
    if (!created) throw new Error("the item was not added");

    const list = async (viewer: User) =>
      (await api(fixture, viewer)("?for=viewer&sort=waiting")).items.map(
        (item: { id: string }) => item.id,
      );
    expect(await list(ana)).toEqual([created.id]);
    expect(await list(cy)).toEqual([created.id]);
    expect(await list(ben)).toEqual([]);
  });
});

describe("inbox item for Everyone", () => {
  it("lets anyone take an item assigned to Everyone", async () => {
    const fixture = await createConversationFixture(testApp());
    await slackConversation(testApp(), "slack:CPUB:1.000001");
    const cal = await user(testApp(), "cal@example.com");
    const id = await addItem(testApp(), {
      kind: "action",
      title: "Pull request needs review",
      body: "It waits on a reviewer.",
      assignees: ["everyone"],
      request: REQUEST,
    });

    const list = await (
      await inboxItemsApi(testApp(), fixture, cal).get("")
    ).json();
    expect(list.items).toMatchObject([{ id, canAct: true, canTake: true }]);
    // An item for Everyone needs no one until a person takes it.
    expect(
      await (await inboxItemsApi(testApp(), fixture, cal).get("/count")).json(),
    ).toEqual({
      decisions: 0,
      needsViewer: 0,
      codeChanges: 0,
      snoozed: 0,
      todos: 0,
    });
    expect(
      await (
        await inboxItemsApi(testApp(), fixture, cal).get(
          "/waiting-conversations",
        )
      ).json(),
    ).toEqual({ conversations: [] });

    // The next item is created later, so the list order is fixed.
    await new Promise((resolve) => setTimeout(resolve, 2));
    const otherId = await addItem(testApp(), {
      kind: "notice",
      title: "Another pull request needs review",
      body: "It waits on a reviewer too.",
      assignees: ["everyone"],
    });

    // The list pages the open items, oldest first. A cursor reads the next
    // page of the same list only.
    const first = await (
      await inboxItemsApi(testApp(), fixture, cal).get("?limit=1")
    ).json();
    expect(first.items).toMatchObject([{ id, canAct: true, canTake: true }]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const cursor = encodeURIComponent(first.nextCursor);
    const second = await (
      await inboxItemsApi(testApp(), fixture, cal).get(
        `?limit=1&cursor=${cursor}`,
      )
    ).json();
    expect(second.items).toMatchObject([{ id: otherId }]);
    expect(second.nextCursor).toBeUndefined();
    expect(
      (
        await inboxItemsApi(testApp(), fixture, cal).get(
          `?q=pull&limit=1&cursor=${cursor}`,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await inboxItemsApi(testApp(), fixture, cal).get(
          `?for=viewer&limit=1&cursor=${cursor}`,
        )
      ).status,
    ).toBe(400);
    const malformed = await inboxItemsApi(testApp(), fixture, cal).get(
      "?limit=1&cursor=not-json",
    );
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({
      error: "Invalid inbox item cursor.",
    });
    // A cursor that an open tab got before a deploy still reads its page.
    const tabCursor = Buffer.from(
      JSON.stringify({
        createdAtMs: Date.parse(first.items[0].createdAt),
        id,
        version: 2,
      }),
    ).toString("base64url");
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, cal).get(
            `?limit=1&cursor=${tabCursor}`,
          )
        ).json()
      ).items,
    ).toMatchObject([{ id: otherId }]);
    // Items for Everyone stay in the inbox list.
    expect(
      (
        await (
          await inboxItemsApi(testApp(), fixture, cal).get("?for=viewer")
        ).json()
      ).items,
    ).toMatchObject([{ id }, { id: otherId }]);

    // The take committed, but its messages did not go out. A retry of the
    // take sends them.
    await takeInboxItem(testApp().sql.db(), {
      id,
      nowMs: Date.now(),
      userId: cal.id,
    });
    await inboxItemsApi(testApp(), fixture, cal).act(id, { action: "take" });
    const taken = await inboxItemsApi(testApp(), fixture, cal).act(id, {
      action: "take",
    });
    expect(await taken.json()).toMatchObject({
      assignedToEveryone: false,
      assignees: [{ email: "cal@example.com" }],
      canTake: false,
      status: "open",
    });
    expect(
      await (await inboxItemsApi(testApp(), fixture, cal).get("/count")).json(),
    ).toEqual({
      decisions: 1,
      needsViewer: 1,
      codeChanges: 0,
      snoozed: 0,
      todos: 0,
    });
    expect(
      await (
        await inboxItemsApi(testApp(), fixture, cal).get(
          "/waiting-conversations",
        )
      ).json(),
    ).toEqual({
      conversations: [
        {
          conversationId: "slack:CPUB:1.000001",
          items: [{ title: "Pull request needs review" }],
          waitingSince: expect.any(String),
        },
      ],
    });
    // A take starts no Turn. The Conversation saves it as a handled
    // Message with its record, so the dashboard still shows it, and a later
    // answer does not change what it shows.
    expect(await pendingMessages(testApp(), "slack:CPUB:1.000001")).toEqual([]);
    expect(
      await savedChanges(testApp(), "slack:CPUB:1.000001", "taken"),
    ).toEqual([
      expect.objectContaining({
        text: expect.stringContaining("cal@example.com took inbox item"),
        meta: expect.objectContaining({
          reviewItemChanges: [{ kind: "taken", reviewItemId: id }],
        }),
      }),
    ]);
    // A local CLI Conversation saves it the same way.
    await testApp().stores.conversations.recordActivity({
      conversationId: CLI_CONVERSATION_ID,
      destination: { platform: "local", conversationId: CLI_CONVERSATION_ID },
      nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
      source: "local",
      visibility: "public",
    });
    const item = await getInboxItem(testApp().sql.db(), id);
    await sendInboxItemMessages(testApp(), {
      change: { kind: "taken", user: cal },
      item: { ...item!, conversationIds: [CLI_CONVERSATION_ID] },
      nowMs: Date.now(),
      queue: fixture.queue,
    });
    expect(await pendingMessages(testApp(), CLI_CONVERSATION_ID)).toEqual([]);
    expect(
      await savedChanges(testApp(), CLI_CONVERSATION_ID, "taken"),
    ).toHaveLength(1);

    // A dismiss also starts no Turn. It is saved the same way.
    const dismissed = await inboxItemsApi(testApp(), fixture, cal).act(id, {
      action: "dismiss",
    });
    expect(dismissed.status).toBe(200);
    expect(await pendingMessages(testApp(), "slack:CPUB:1.000001")).toEqual([]);
    // The Message names Cal's Identity, so the dashboard shows his photo.
    const [calIdentity] = await testApp()
      .sql.db()
      .select({ id: juniorIdentities.id })
      .from(juniorIdentities)
      .where(
        and(
          eq(juniorIdentities.provider, "junior"),
          eq(juniorIdentities.providerSubjectId, "cal@example.com"),
        ),
      );
    expect(
      await savedChanges(testApp(), "slack:CPUB:1.000001", "dismissed"),
    ).toEqual([
      expect.objectContaining({
        authorIdentityId: calIdentity!.id,
        text: expect.stringContaining("cal@example.com dismissed inbox item"),
        meta: expect.objectContaining({
          reviewItemChanges: [{ kind: "dismissed", reviewItemId: id }],
        }),
      }),
    ]);
    // The next Turn gets the dismiss as a note, so the agent does not keep
    // treating the item as open.
    await createTurnLifecycle(testApp()).start({
      conversationId: "slack:CPUB:1.000001",
      createdAtMs: Date.now(),
      inputMessageIds: ["after-dismiss-message"],
      surface: "internal",
      turnId: "after-dismiss",
    });
    expect(
      await loadTurnConversationNotes(testApp(), {
        conversationId: "slack:CPUB:1.000001",
        turnId: "after-dismiss",
      }),
    ).toEqual([
      expect.stringMatching(
        new RegExp(
          `^cal@example\\.com dismissed inbox item .*\\(${id}\\)\\. It is closed with no answer\\.`,
        ),
      ),
    ]);
  });
});
