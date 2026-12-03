import { describe, expect, it } from "vitest";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";
import {
  canReadInboxItem,
  type InboxItemReader,
} from "@/chat/inbox-items/access";
import {
  getInboxItem,
  insertInboxItem,
  searchInboxItems,
  type InboxItemVisibility,
} from "@/chat/inbox-items/store";
import { recordAutomationExecution } from "@/chat/automations/execution-stats";
import { juniorAutomations, juniorIdentities } from "@/db/schema";
import { useAppContext } from "../fixtures/app-context";
import { automationDestinationId } from "@/chat/automations/destination-id";

const testApp = useAppContext();

const T123 = { provider: "slack", providerTenantId: "T123" };
const T999 = { provider: "slack", providerTenantId: "T999" };
const PUBLIC_CONVERSATION = "slack:CPUB:1.000001";
const PRIVATE_CONVERSATION = "slack:CPRIV:1.000002";
const OTHER_CONVERSATION = "slack:COTHER:1.000003";
const CONVERTED_CONVERSATION = "slack:CCONV:1.000004";

async function conversation(
  conversationId: string,
  visibility: InboxItemVisibility,
): Promise<void> {
  await testApp().stores.conversations.recordActivity({
    conversationId,
    destination: {
      platform: "slack",
      teamId: "T123",
      channelId: conversationId.split(":")[1]!,
    },
    nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
    source: "slack",
    visibility,
  });
}

/** A Task under `parentConversationId`, which owns items of its own. */
async function childTask(parentConversationId: string): Promise<string> {
  const childConversationId = `${parentConversationId}:task`;
  await testApp().stores.conversations.createChild({
    childConversationId,
    kind: "task",
    parentConversationId,
    nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
  });
  return childConversationId;
}

async function userId(email: string): Promise<string> {
  const user = await resolveViewerUserFromSql(
    testApp(),
    testApp().sql.db(),
    email,
  );
  if (!user) throw new Error(`no user for ${email}`);
  return user.id;
}

async function addItem(input: {
  assigneeUserIds: string[];
  automationId?: string;
  conversationId: string;
  key: string;
  kind?: "action" | "notice";
  visibility: InboxItemVisibility;
}): Promise<string> {
  // A run of an Automation adds its item from the run's own Conversation.
  let ownerId = input.conversationId;
  if (input.automationId) {
    // Each run has its own channel, so it keeps its own visibility.
    ownerId = `slack:CRUN${input.key.replaceAll("-", "").toUpperCase()}:1.000001`;
    await conversation(ownerId, input.visibility);
    await recordAutomationExecution(testApp(), input.automationId, {
      conversationId: ownerId,
      executionId: `run-${input.key}`,
    });
  }
  const item = await insertInboxItem(testApp(), testApp().sql.db(), {
    subject: { id: input.key, kind: "question" },
    owner: { id: ownerId, kind: "conversation" },
    assignedToEveryone: false,
    assigneeUserIds: input.assigneeUserIds,
    body: "Body",
    conversationIds: [input.conversationId],
    kind: input.kind ?? "notice",
    nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
    // An action item asks a question.
    ...(input.kind === "action"
      ? {
          request: {
            question: "Ship it?",
            fields: [{ id: "note", kind: "text" as const, label: "Note" }],
          },
        }
      : undefined),
    title: input.key,
  });
  if (!item) throw new Error(`no item for ${input.key}`);
  return item.id;
}

describe("inbox item access", () => {
  it("gives the same readers in search and in get", async () => {
    await conversation(PUBLIC_CONVERSATION, "public");
    await conversation(PRIVATE_CONVERSATION, "private");
    await conversation(OTHER_CONVERSATION, "public");
    // The private channel became public. Its Destination follows, but the
    // Conversation stays private.
    await conversation(CONVERTED_CONVERSATION, "private");
    await conversation(CONVERTED_CONVERSATION, "public");
    // A child reads its own row, which holds its root's visibility and
    // Destination.
    const publicChild = await childTask(PUBLIC_CONVERSATION);
    const convertedChild = await childTask(CONVERTED_CONVERSATION);
    const ana = await userId("ana@example.com");
    const carl = await userId("carl@example.com");
    await testApp()
      .sql.db()
      .insert(juniorIdentities)
      .values({
        createdAt: new Date(1),
        id: "identity:creator",
        kind: "user",
        provider: "slack",
        providerSubjectId: "UCREATOR",
        providerTenantId: "T123",
        updatedAt: new Date(1),
        userId: carl,
      });
    await testApp()
      .sql.db()
      .insert(juniorAutomations)
      .values({
        channelId: "CPUB",
        destinationId: await automationDestinationId(testApp().sql.db(), {
          platform: "slack",
          teamId: "T123",
          channelId: "CPUB",
        }),
        createdAtMs: 1,
        creatorIdentityId: "identity:creator",
        creatorSlackUserId: "UCREATOR",
        id: "auto-1",
        instruction: "Check entries.",
        kind: "scheduled",
        record: {} as any,
        status: "active",
        teamId: "T123",
      });
    const ids = {
      publicItem: await addItem({
        assigneeUserIds: [ana],
        automationId: "auto-1",
        conversationId: PUBLIC_CONVERSATION,
        key: "public",
        visibility: "public",
      }),
      privateItem: await addItem({
        assigneeUserIds: [ana],
        conversationId: PRIVATE_CONVERSATION,
        key: "private",
        visibility: "private",
      }),
      publicQuestion: await addItem({
        assigneeUserIds: [ana],
        conversationId: PUBLIC_CONVERSATION,
        key: "public-question",
        kind: "action",
        visibility: "public",
      }),
      convertedItem: await addItem({
        assigneeUserIds: [ana],
        conversationId: CONVERTED_CONVERSATION,
        key: "converted",
        visibility: "private",
      }),
      privateAutomationItem: await addItem({
        assigneeUserIds: [carl],
        automationId: "auto-1",
        conversationId: PRIVATE_CONVERSATION,
        key: "private-automation",
        visibility: "private",
      }),
      publicChildItem: await addItem({
        assigneeUserIds: [ana],
        conversationId: publicChild,
        key: "public-child",
        visibility: "public",
      }),
      convertedChildItem: await addItem({
        assigneeUserIds: [ana],
        conversationId: convertedChild,
        key: "converted-child",
        visibility: "private",
      }),
    };
    type Name = keyof typeof ids;

    const cases: Array<[string, InboxItemReader, Name[]]> = [
      ["nobody", {}, []],
      [
        "same tenant",
        { tenants: [T123] },
        ["publicChildItem", "publicItem", "publicQuestion"],
      ],
      ["other tenant", { tenants: [T999] }, []],
      [
        "assigned User",
        { userId: ana },
        [
          "convertedChildItem",
          "convertedItem",
          "privateItem",
          "publicChildItem",
          "publicItem",
          "publicQuestion",
        ],
      ],
      ["other assigned User", { userId: carl }, ["privateAutomationItem"]],
      [
        "public linked Conversation",
        { conversationId: PUBLIC_CONVERSATION },
        ["publicItem", "publicQuestion"],
      ],
      [
        "person who views a public Conversation",
        { publicConversationId: PUBLIC_CONVERSATION },
        ["publicQuestion"],
      ],
      [
        "private linked Conversation",
        { conversationId: PRIVATE_CONVERSATION },
        ["privateAutomationItem", "privateItem"],
      ],
      [
        "agent in another Conversation of the tenant",
        { conversationId: OTHER_CONVERSATION, tenants: [T123] },
        ["publicChildItem", "publicItem", "publicQuestion"],
      ],
      [
        "Automation",
        { automationId: "auto-1" },
        ["privateAutomationItem", "publicItem"],
      ],
    ];

    const items = await Promise.all(
      Object.values(ids).map((id) => getInboxItem(testApp().sql.db(), id)),
    );
    const actual: Record<string, { get: string[]; search: string[] }> = {};
    const wanted: Record<string, { get: string[]; search: string[] }> = {};
    for (const [label, reader, expected] of cases) {
      const expectedIds = expected.map((name) => ids[name]).sort();
      wanted[label] = { get: expectedIds, search: expectedIds };
      const searched = await searchInboxItems(testApp().sql.db(), reader, {
        limit: 10,
        statuses: ["open", "done", "dismissed"],
      });
      actual[label] = {
        get: items
          .filter((item) => item && canReadInboxItem(item, reader))
          .map((item) => item!.id)
          .sort(),
        search: searched.map((item) => item.id).sort(),
      };
    }
    expect(actual).toEqual(wanted);
  });
});
