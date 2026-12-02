import type { AppContext } from "@/app/context";
import { createUpdateInboxItemTool } from "@/chat/inbox-items/tools/update";
import {
  defineJuniorPlugin,
  type PluginRegistration,
  type User,
} from "@sentry/junior-plugin-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";
import { createPluginConversationChanges } from "@/chat/plugins/conversation-changes";
import { closeInboxItemsAnsweredByReply } from "@/chat/inbox-items/actions";
import {
  getOpenInboxItemBySubject,
  getInboxItem,
} from "@/chat/inbox-items/store";
import {
  countInboxItemsNeedingUserBySubject,
  listWaitingConversations,
} from "@/chat/inbox-items/waiting";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { measureSql } from "../fixtures/sql-budget";
import {
  juniorConversationParticipants,
  juniorIdentities,
  juniorInboxSnoozes,
} from "@/db/schema";
import {
  ownedPluginInboxItems,
  TEST_PLUGIN_INBOX_OWNER,
} from "../fixtures/plugin-inbox-owners";
import { createTestApp } from "../fixtures/test-app";

const services = (app: AppContext) =>
  createSlackInboxItemToolServices(app, createConversationWorkQueueTestAdapter);

/** Item ids that plugin changes showed, in order. */
let shown: string[] = [];
const show = async (itemId: string) => {
  shown.push(itemId);
};

async function conversation(
  app: AppContext,
  conversationId: string,
  visibility: "public" | "private",
): Promise<void> {
  await app.stores.conversations.recordActivity({
    conversationId,
    destination: { platform: "slack", teamId: "T123", channelId: "C1" },
    nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
    source: "slack",
    visibility,
  });
}

/** Add a User with one Slack Identity, and return the Identity id. */
async function person(
  app: AppContext,
  email: string,
): Promise<{ identityId: string; user: User }> {
  const user = await resolveViewerUserFromSql(app, app.sql.db(), email);
  if (!user) throw new Error(`no user for ${email}`);
  const identityId = `identity:${email}`;
  await app.sql
    .db()
    .insert(juniorIdentities)
    .values({
      createdAt: new Date(1),
      id: identityId,
      kind: "user",
      provider: "slack",
      providerSubjectId: email,
      providerTenantId: "T123",
      updatedAt: new Date(1),
      userId: user.id,
    });
  return { identityId, user };
}

/** Add a User as a person in a root Conversation. */
async function participant(
  app: AppContext,
  rootConversationId: string,
  user: User,
): Promise<void> {
  await app.sql
    .db()
    .insert(juniorConversationParticipants)
    .values({
      lastMessageAt: new Date(1),
      rootConversationId,
      userId: user.id,
    });
}

const NOTICE = {
  body: "**Fix the thing** is approved, and GitHub says that it can merge. Merge it, or say why not.",
  subject: {
    id: "https://github.com/getsentry/junior/pull/946",
    kind: "ready",
  },
  title: "Ready to merge · #946",
};

/** A plugin that registers the `ready` subject kind. */
function readyPlugin(name: string): PluginRegistration {
  return defineJuniorPlugin({
    inboxSubjects: [
      {
        kind: "ready",
        label: "Ready to merge",
        owner: TEST_PLUGIN_INBOX_OWNER,
      },
    ],
    manifest: { description: `${name} test plugin`, displayName: name, name },
  });
}

describe("plugin inbox items", () => {
  let appContext: AppContext;
  beforeEach(async () => {
    ({ context: appContext } = await createTestApp({
      plugins: defineJuniorPlugins([
        readyPlugin("github"),
        readyPlugin("linear"),
      ]),
    }));
  });

  afterEach(async () => {
    shown = [];
  });

  it("waits on the assignee only when the plugin asks", async () => {
    await conversation(appContext, "slack:C1:1.000001", "public");
    const ana = await person(appContext, "ana@example.com");
    await participant(appContext, "slack:C1:1.000001", ana.user);
    const items = ownedPluginInboxItems(appContext, {
      conversationId: "slack:C1:1.000001",
      plugin: "github",
      show,
    });

    // A notice is for information: it does not wait on Ana.
    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [ana.identityId],
      assigneeIdentityIds: [ana.identityId],
    });
    expect(
      await listWaitingConversations(appContext.sql.db(), ana.user.id),
    ).toEqual([]);

    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [ana.identityId],
      assigneeIdentityIds: [ana.identityId],
      waitsOnAssignees: true,
    });
    expect(
      await getOpenInboxItemBySubject(appContext.sql.db(), {
        id: NOTICE.subject.id,
        kind: "github:ready",
      }),
    ).toMatchObject({ kind: "action", status: "open" });
    // The dashboard shows the plugin's mark next to the title.
    expect(
      await listWaitingConversations(appContext.sql.db(), ana.user.id),
    ).toEqual([
      {
        conversationId: "slack:C1:1.000001",
        items: [{ plugin: "github", title: NOTICE.title }],
        waitingSince: expect.any(String),
      },
    ]);
    expect(
      await countInboxItemsNeedingUserBySubject(
        appContext.sql.db(),
        ana.user.id,
      ),
    ).toEqual([expect.objectContaining({ decisions: 0, total: 1 })]);

    // A reply cannot close it: the plugin closes it when the provider state
    // changes. No item can match, so the reply check stops early.
    let checkedReply = false;
    await closeInboxItemsAnsweredByReply(appContext, {
      canAnswer: async () => {
        checkedReply = true;
        return false;
      },
      conversationId: "slack:C1:1.000001",
      delivery: {} as any,
      resolveUser: async () => ana.user,
      text: "Merged it, thanks.",
    });
    expect(checkedReply).toBe(false);
  });

  it("keeps one open notice per plugin key and closes it", async () => {
    await conversation(appContext, "slack:C1:1.000001", "public");
    const ana = await person(appContext, "ana@example.com");
    await participant(appContext, "slack:C1:1.000001", ana.user);
    const items = ownedPluginInboxItems(appContext, {
      conversationId: "slack:C1:1.000001",
      plugin: "github",
      show,
    });

    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [ana.identityId],
      assigneeIdentityIds: [ana.identityId],
    });
    const added = await getOpenInboxItemBySubject(appContext.sql.db(), {
      id: NOTICE.subject.id,
      kind: "github:ready",
    });
    expect(added).toMatchObject({
      owner: { id: "slack:C1:1.000001", kind: "conversation" },
      assignees: [{ email: "ana@example.com", userId: ana.user.id }],
      conversationIds: ["slack:C1:1.000001"],
      kind: "notice",
      status: "open",
      subject: { id: NOTICE.subject.id, kind: "github:ready" },
      title: NOTICE.title,
      visibility: "public",
    });

    // A repeat updates the open item.
    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [ana.identityId],
      assigneeIdentityIds: [ana.identityId],
      title: "Still ready to merge",
    });
    expect(
      await getOpenInboxItemBySubject(appContext.sql.db(), {
        id: NOTICE.subject.id,
        kind: "github:ready",
      }),
    ).toMatchObject({ id: added!.id, title: "Still ready to merge" });

    // An agent in another public Conversation of the tenant cannot change
    // the plugin notice. Its own dedupe keys are in another namespace.
    await conversation(appContext, "slack:C1:1.000002", "public");
    const agent = {
      app: appContext,
      conversationId: "slack:C1:1.000002",
      resolveActorIdentity: async () => ({
        identity: { id: ana.identityId } as any,
        user: ana.user,
      }),
      source: { kind: "slack" } as any,
    };
    await expect(
      createUpdateInboxItemTool(agent, services(appContext)).execute!(
        { id: added!.id, reason: "Not needed.", status: "dismissed" } as any,
        {} as any,
      ),
    ).rejects.toThrow("Only the plugin or a person can change it");

    await expect(
      items.close({
        subject: NOTICE.subject,
        reason: "The pull request merged.",
        status: "done",
      }),
    ).resolves.toBe(true);
    expect(await getInboxItem(appContext.sql.db(), added!.id)).toMatchObject({
      closeReason: "The pull request merged.",
      status: "done",
    });
    // A close with no open item does nothing.
    await expect(
      items.close({
        subject: NOTICE.subject,
        reason: "Again.",
        status: "dismissed",
      }),
    ).resolves.toBe(false);
    expect(await getInboxItem(appContext.sql.db(), added!.id)).toMatchObject({
      closeReason: "The pull request merged.",
    });
    // The add, the update, and the close each show the item. The second
    // close changes nothing, so it shows nothing.
    expect(shown).toEqual([added!.id, added!.id, added!.id]);

    // The key is scoped to the plugin, so another plugin has its own item.
    await ownedPluginInboxItems(appContext, {
      conversationId: "slack:C1:1.000001",
      plugin: "linear",
      show,
    }).upsert({ ...NOTICE, askedIdentityIds: [], assigneeIdentityIds: [] });
    expect(
      await getOpenInboxItemBySubject(appContext.sql.db(), {
        id: NOTICE.subject.id,
        kind: "linear:ready",
      }),
    ).toMatchObject({ assignees: [], status: "open" });
  });

  it("keeps one item for the asks of several people, and closes it when nobody is left", async () => {
    await conversation(appContext, "slack:C1:1.000001", "public");
    const ana = await person(appContext, "ana@example.com");
    const bo = await person(appContext, "bo@example.com");
    // Cy is not in the Conversation, so Junior cannot assign him.
    const cy = await person(appContext, "cy@example.com");
    await participant(appContext, "slack:C1:1.000001", ana.user);
    await participant(appContext, "slack:C1:1.000001", bo.user);
    const items = ownedPluginInboxItems(appContext, {
      conversationId: "slack:C1:1.000001",
      plugin: "github",
      show,
    });
    const both = [ana.identityId, bo.identityId];
    const open = async () =>
      await getOpenInboxItemBySubject(appContext.sql.db(), {
        id: NOTICE.subject.id,
        kind: "github:ready",
      });
    const assignees = async () =>
      (await open())?.assignees.map((assignee) => assignee.userId) ?? [];

    // Only the person whom an event asks joins the item.
    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [ana.identityId],
      assigneeIdentityIds: both,
    });
    expect(await assignees()).toEqual([ana.user.id]);
    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [bo.identityId],
      assigneeIdentityIds: both,
    });
    expect((await assignees()).sort()).toEqual(
      [ana.user.id, bo.user.id].sort(),
    );
    const item = await open();
    await appContext.sql.db().insert(juniorInboxSnoozes).values({
      createdAt: new Date(),
      id: "snooze-bo",
      inboxItemId: item!.id,
      state: "snoozed",
      userId: bo.user.id,
    });

    // Bo's ask ends, so he leaves the item, and his snooze ends. Ana keeps it.
    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [],
      assigneeIdentityIds: [ana.identityId],
    });
    expect(await assignees()).toEqual([ana.user.id]);
    expect(
      await appContext.sql
        .db()
        .select({ state: juniorInboxSnoozes.state })
        .from(juniorInboxSnoozes),
    ).toEqual([{ state: "cancelled" }]);

    // Bo has an ask again, but no event gave it, so he does not come back.
    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [],
      assigneeIdentityIds: both,
      title: "Still ready to merge",
    });
    expect(await assignees()).toEqual([ana.user.id]);

    // Ana's ask ends too. The only ask now is Cy's, and Junior cannot
    // assign him, so nobody is left and the item closes.
    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [cy.identityId],
      assigneeIdentityIds: [cy.identityId],
    });
    expect(await open()).toBeUndefined();
    expect(await getInboxItem(appContext.sql.db(), item!.id)).toMatchObject({
      closeReason: "Nobody on the item has an ask now.",
      status: "done",
    });

    // Events that add the item at once all keep their asks.
    const dee = await person(appContext, "dee@example.com");
    await participant(appContext, "slack:C1:1.000001", dee.user);
    const all = [ana.identityId, bo.identityId, dee.identityId];
    await Promise.all(
      [ana, bo, dee].map((asked) =>
        items.upsert({
          ...NOTICE,
          askedIdentityIds: [asked.identityId],
          assigneeIdentityIds: all,
        }),
      ),
    );
    expect((await assignees()).sort()).toEqual(
      [ana.user.id, bo.user.id, dee.user.id].sort(),
    );
  });

  it("saves the item closes of a batch together or not at all", async () => {
    const conversationId = "slack:C1:1.000001";
    await conversation(appContext, conversationId, "public");
    const items = ownedPluginInboxItems(appContext, {
      conversationId,
      plugin: "github",
      show,
    });
    await items.upsert({
      ...NOTICE,
      askedIdentityIds: [],
      assigneeIdentityIds: [],
    });
    const item = await getOpenInboxItemBySubject(appContext.sql.db(), {
      id: NOTICE.subject.id,
      kind: "github:ready",
    });
    const changes = createPluginConversationChanges(appContext, {
      plugin: "github",
      show,
    });
    const close = {
      subject: NOTICE.subject,
      reason: "The pull request merged.",
      status: "done",
    } as const;
    const merged = { inboxItems: [{ close, conversationId }] };

    // The close of the item from a Conversation that does not own it
    // fails the batch, so the item stays open.
    await expect(
      changes.apply({
        inboxItems: [
          { close, conversationId: "slack:C1:9.000009" },
          ...merged.inboxItems,
        ],
      }),
    ).rejects.toThrow("belongs to another Conversation than slack:C1:9.000009");
    expect(await getInboxItem(appContext.sql.db(), item!.id)).toMatchObject({
      status: "open",
    });

    // A batch over the limit saves nothing.
    await expect(
      changes.apply({
        inboxItems: Array.from({ length: 101 }, () => merged.inboxItems[0]!),
      }),
    ).rejects.toThrow("more than the limit of 100");

    // One read finds the open items of every entry, so more entries whose
    // subject has no open item send no more statements.
    const unopened = (number: number) => ({
      close: {
        ...close,
        subject: {
          ...NOTICE.subject,
          id: `https://github.com/getsentry/junior/pull/${number}`,
        },
      },
      conversationId,
    });
    const one = await measureSql(() =>
      changes.apply({ inboxItems: [unopened(947)] }),
    );
    const three = await measureSql(() =>
      changes.apply({ inboxItems: [947, 948, 949].map(unopened) }),
    );
    expect(three.sql.statements).toBe(one.sql.statements);

    await changes.apply(merged);
    expect(await getInboxItem(appContext.sql.db(), item!.id)).toMatchObject({
      closeReason: "The pull request merged.",
      status: "done",
    });
    // The add and the close show the item. The failed batch shows nothing.
    expect(shown).toEqual([item!.id, item!.id]);
  });

  it.each(["public", "private"] as const)(
    "assigns a %s notice only to people in its Conversation",
    async (visibility) => {
      await conversation(appContext, "slack:D1:1.000001", visibility);
      const ana = await person(appContext, "ana@example.com");
      const ben = await person(appContext, "ben@example.com");
      await participant(appContext, "slack:D1:1.000001", ana.user);
      const items = ownedPluginInboxItems(appContext, {
        conversationId: "slack:D1:1.000001",
        plugin: "github",
        show,
      });

      // Ben is not in the Conversation, so the notice leaves him out.
      await items.upsert({
        ...NOTICE,
        askedIdentityIds: [ben.identityId, ana.identityId],
        assigneeIdentityIds: [ben.identityId, ana.identityId],
      });
      expect(
        await getOpenInboxItemBySubject(appContext.sql.db(), {
          id: NOTICE.subject.id,
          kind: "github:ready",
        }),
      ).toMatchObject({
        assignees: [{ userId: ana.user.id }],
        visibility,
      });
    },
  );
});
