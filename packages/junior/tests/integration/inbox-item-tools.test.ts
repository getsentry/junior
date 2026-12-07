import { createSearchInboxItemsTool } from "@/inbox/tools/search";
import type { Identity, User } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { resolveViewerUserFromSql } from "@/chat/plugins/viewer";
import { actOnInboxItem } from "@/inbox/actions";
import { getInboxItem, insertInboxItem } from "@/inbox/store";
import { closeInboxItem } from "@/inbox/close";
import {
  juniorAutomations,
  juniorConversationParticipants,
  juniorIdentities,
  juniorInboxItems,
} from "@/db/schema";
import { createUpdateInboxItemTool } from "@/inbox/tools/update";
import { listOpenAutomationQuestions } from "@/inbox/automation-questions";
import { createAskUserQuestionTool } from "@/inbox/tools/ask-user-question";
import { recordAutomationExecution } from "@/automations/execution-stats";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { getConversation } from "@/chat/task-execution/store";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { createConversationWorkQueueTestAdapter } from "../fixtures/conversation-work";
import { ask } from "../fixtures/questions";
import { useAppContext } from "../fixtures/app-context";
import { automationDestinationId } from "@/automations/destination-id";

const testApp = useAppContext();

type Context = Pick<
  ToolRuntimeContext,
  | "actorIsApp"
  | "app"
  | "conversationId"
  | "resolveActorIdentity"
  | "source"
  | "turnId"
>;

// Parse the input first, as the agent runtime does.
async function execute(
  tool: any,
  input: unknown,
  toolCallId?: string,
): Promise<any> {
  return await tool.execute(
    tool.prepareArguments(input),
    (toolCallId ? { toolCallId } : {}) as any,
  );
}

const queue = createConversationWorkQueueTestAdapter();

const services = () => createSlackInboxItemToolServices(testApp(), () => queue);

function tools(context: Context) {
  return {
    add: createAskUserQuestionTool(context, services()),
    search: createSearchInboxItemsTool(context, services()),
    update: createUpdateInboxItemTool(context, services()),
  };
}

async function user(email: string): Promise<User> {
  const resolved = await resolveViewerUserFromSql(
    testApp(),
    testApp().sql.db(),
    email,
  );
  if (!resolved) throw new Error(`no user for ${email}`);
  return resolved;
}

function asActor(actor: User | undefined): Context["resolveActorIdentity"] {
  return async () =>
    actor
      ? { identity: { id: `identity:${actor.id}` } as Identity, user: actor }
      : undefined;
}

async function conversation(
  conversationId: string,
  channelId: string,
  visibility: "public" | "private",
  teamId = "T123",
): Promise<void> {
  await testApp().stores.conversations.recordActivity({
    conversationId,
    destination: { platform: "slack", teamId, channelId },
    nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
    source: "slack",
    visibility,
  });
}

/** Make the user an active Participant of a Conversation. */
async function participant(conversationId: string, member: User) {
  await testApp()
    .sql.db()
    .insert(juniorConversationParticipants)
    .values({
      lastMessageAt: new Date("2026-10-01T12:05:00.000Z"),
      rootConversationId: conversationId,
      userId: member.id,
    });
}

const QUESTION = {
  question: "Approve or reject the acme entry?",
  header: "Decision",
  options: [
    { label: "Approve (Recommended)", description: "Its license is fine." },
    { label: "Reject", description: "Its license is not Fair Source." },
  ],
};

function automationRun(conversationId: string, turnId?: string): Context {
  return {
    app: testApp(),
    conversationId,
    resolveActorIdentity: asActor(undefined),
    source: { kind: "scheduled_automation" },
    ...(turnId ? { turnId } : undefined),
  };
}

// The copy of a question item's content that the release before this one
// reads on the item.
async function legacyCopy(id: string) {
  const [row] = await testApp()
    .sql.db()
    .select({ request: juniorInboxItems.request })
    .from(juniorInboxItems)
    .where(eq(juniorInboxItems.id, id));
  return row;
}

describe("inbox item tools", () => {
  it("changes a question of an earlier run by its id", async () => {
    await conversation("slack:CPUB:1.000001", "CPUB", "public");
    await conversation("slack:CPUB:1.000002", "CPUB", "public");
    const ana = await user("ana@example.com");
    const ben = await user("ben@example.com");
    for (const conversationId of [
      "slack:CPUB:1.000001",
      "slack:CPUB:1.000002",
    ]) {
      await participant(conversationId, ana);
      await participant(conversationId, ben);
    }
    const first = tools(automationRun("slack:CPUB:1.000001", "turn-1"));
    const second = tools(automationRun("slack:CPUB:1.000002", "turn-2"));
    const add = { questions: [QUESTION] };

    await expect(execute(first.add, { ...add, questions: [] })).rejects.toThrow(
      "questions",
    );
    await expect(
      execute(first.add, {
        ...add,
        questions: [
          {
            ...QUESTION,
            options: QUESTION.options.map((option) => ({
              ...option,
              label: `${option.label.replace(" (Recommended)", "")} (Recommended)`,
            })),
          },
        ],
      }),
    ).rejects.toThrow("can recommend only one option");
    const added = await execute(first.add, add, "call-1");
    // A Turn replays a call that committed before its result was saved, and
    // the replay returns the item that the call added.
    const replayed = await execute(first.add, add, "call-1");
    expect(replayed.item.id).toBe(added.item.id);
    // Another Conversation's call with the same id asks its own question.
    const elsewhere = await execute(second.add, add, "call-1");
    expect(elsewhere.item.id).not.toBe(added.item.id);
    expect(elsewhere.item.subject).toEqual({
      id: "askUserQuestion:slack:CPUB:1.000002:call-1",
      kind: "question",
    });
    expect((await execute(second.add, add, "call-1")).item.id).toBe(
      elsewhere.item.id,
    );
    await closeInboxItem(testApp().sql.db(), {
      id: elsewhere.item.id,
      nowMs: Date.now(),
      status: "dismissed",
    });
    // Each add asks a new question, with its own id.
    expect(added.item.subject).toEqual({
      id: "askUserQuestion:slack:CPUB:1.000001:call-1",
      kind: "question",
    });
    // Each question is its own field, and nothing is asked above them.
    expect(added.item).toMatchObject({
      kind: "action",
      title: "Approve or reject the acme entry?",
    });
    expect(added.item.request).toEqual({
      fields: [
        {
          id: "q1",
          kind: "choice",
          label: "Decision",
          description: "Approve or reject the acme entry?",
          options: [
            {
              label: "Approve",
              description: "Its license is fine.",
              recommended: true,
            },
            { label: "Reject", description: "Its license is not Fair Source." },
          ],
        },
      ],
    });
    const again = await execute(second.update, {
      id: added.item.id,
      questions: [{ ...QUESTION, question: "Approve the acme entry again?" }],
      assignees: ["ana@example.com"],
    });
    expect(again.item).toMatchObject({
      id: added.item.id,
      title: "Approve the acme entry again?",
      assignees: ["ana@example.com"],
      visibility: "public",
    });
    expect(
      JSON.stringify((await legacyCopy(added.item.id))?.request),
    ).toContain("Approve the acme entry again?");
    // A later run changes the choices of the question by its id.
    const changed = await execute(second.update, {
      id: added.item.id,
      questions: [
        {
          ...QUESTION,
          options: [
            { label: "Approve", description: "Its license is fine." },
            { label: "Hold", description: "Wait for legal." },
          ],
        },
      ],
    });
    expect(
      changed.item.request.fields[0].options.map(
        (option: { label: string }) => option.label,
      ),
    ).toEqual(["Approve", "Hold"]);
    // The item points to the Turn that asked it, not the one that changed it.
    expect(
      (await getInboxItem(testApp().sql.db(), added.item.id))?.addedByTurnId,
    ).toBe("turn-1");

    // A person in another public Conversation finds it by its question id.
    await conversation("slack:COTHER:1.000003", "COTHER", "public");
    const reader = tools({
      app: testApp(),
      conversationId: "slack:COTHER:1.000003",
      resolveActorIdentity: asActor(ana),
      source: { kind: "web", conversationId: "web:1" } as any,
    });
    const found = await execute(reader.search, {
      subject_id: added.item.subject.id,
    });
    expect(found.items.map((item: any) => item.id)).toEqual([added.item.id]);
    expect(
      (await execute(reader.search, { assignee: "ana@example.com" })).count,
    ).toBe(1);

    // A Slack mention resolves only inside the workspace of the item.
    await testApp()
      .sql.db()
      .insert(juniorIdentities)
      .values({
        createdAt: new Date(1),
        id: "identity:T999:U999",
        kind: "user",
        provider: "slack",
        providerSubjectId: "U999",
        providerTenantId: "T999",
        updatedAt: new Date(1),
        userId: ben.id,
      });
    await expect(
      execute(first.update, { id: added.item.id, assignees: ["<@U999>"] }),
    ).rejects.toThrow("<@U999> has no User yet");

    // A public item stays inside its Slack workspace.
    await conversation("slack:CFAR:1.000004", "CFAR", "public", "T999");
    // Ana is assigned, but an agent there still cannot read or change it.
    const outsider = tools({
      app: testApp(),
      conversationId: "slack:CFAR:1.000004",
      resolveActorIdentity: asActor(ana),
      source: { kind: "slack" } as any,
    });
    expect((await execute(outsider.search, {})).count).toBe(0);
    const theirs = await execute(outsider.add, add);
    expect(theirs.item.id).not.toBe(added.item.id);
    await expect(
      execute(outsider.update, {
        id: added.item.id,
        status: "done",
        reason: "not mine",
      }),
    ).rejects.toThrow("is not found");
    await expect(
      execute(first.update, {
        id: added.item.id,
        conversation_ids: ["slack:CPUB:1.000001", "slack:CFAR:1.000004"],
      }),
    ).rejects.toThrow("Conversation slack:CFAR:1.000004 is not found.");
  });

  it("keeps an item of a private Conversation for its assigned Users", async () => {
    await conversation("slack:CPRIV:1.000001", "CPRIV", "private");
    await conversation("slack:CPUB:1.000002", "CPUB", "public");
    const ana = await user("ana@example.com");
    const ben = await user("ben@example.com");
    const owner = tools({
      app: testApp(),
      conversationId: "slack:CPRIV:1.000001",
      resolveActorIdentity: asActor(ana),
      source: { kind: "slack" } as any,
    });
    const notice = {
      questions: ask("Rotate the key"),
    };

    const added = await execute(owner.add, notice);
    expect(added.item).toMatchObject({
      assignees: ["ana@example.com"],
      visibility: "private",
    });
    await expect(
      execute(owner.update, { id: added.item.id, assignees: ["everyone"] }),
    ).rejects.toThrow("cannot be assigned to Everyone");
    // Ben never took part in the private Conversation.
    await expect(
      execute(owner.update, {
        id: added.item.id,
        assignees: ["ben@example.com"],
      }),
    ).rejects.toThrow("only to people in its Conversation");
    // Its own Conversation cannot make it public by changing its links.
    await expect(
      execute(owner.update, {
        id: added.item.id,
        conversation_ids: ["slack:CPUB:1.000002"],
      }),
    ).rejects.toThrow("links only to the Conversation that added it");
    // Nor can it drop its own link and hide the item from itself.
    const relinked = await execute(owner.update, {
      id: added.item.id,
      conversation_ids: [],
    });
    expect(relinked.item.conversation_ids).toEqual(["slack:CPRIV:1.000001"]);
    // Ana is assigned, but an agent in a public Conversation cannot read it
    // into that Conversation.
    const anaInPublic = tools({
      app: testApp(),
      conversationId: "slack:CPUB:1.000002",
      resolveActorIdentity: asActor(ana),
      source: { kind: "slack" } as any,
    });
    expect((await execute(anaInPublic.search, {})).count).toBe(0);
    await expect(
      execute(anaInPublic.update, {
        id: added.item.id,
        questions: ask("Seen"),
      }),
    ).rejects.toThrow("is not found");

    // Ben is not assigned and his Conversation is not linked.
    const other = tools({
      app: testApp(),
      conversationId: "slack:CPUB:1.000002",
      resolveActorIdentity: asActor(ben),
      source: { kind: "slack" } as any,
    });
    expect((await execute(other.search, {})).count).toBe(0);
    await expect(
      execute(other.update, { id: added.item.id, questions: ask("Mine now") }),
    ).rejects.toThrow("is not found");
    // A private Conversation cannot write into a public item, because other
    // Conversations read that item.
    const shared = await execute(other.add, notice);
    await expect(
      execute(owner.update, {
        id: shared.item.id,
        questions: ask("Private detail."),
      }),
    ).rejects.toThrow("A public item changes only from a public Conversation");
    // Nor can he link a private Conversation that he cannot see.
    await expect(
      execute(other.update, {
        id: shared.item.id,
        conversation_ids: ["slack:CPRIV:1.000001"],
      }),
    ).rejects.toThrow("Conversation slack:CPRIV:1.000001 is not found.");
  });

  it("keeps the people of a private Automation item in later runs", async () => {
    await conversation("slack:DRUN:1.000001", "DRUN", "private");
    await conversation("slack:DRUN:1.000002", "DRUN", "private");
    const ana = await user("ana@example.com");
    await testApp()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: new Date(1),
        rootConversationId: "slack:DRUN:1.000001",
        userId: ana.id,
      });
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
        userId: ana.id,
      });
    await testApp()
      .sql.db()
      .insert(juniorAutomations)
      .values({
        channelId: "DRUN",
        destinationId: await automationDestinationId(testApp().sql.db(), {
          platform: "slack",
          teamId: "T123",
          channelId: "DRUN",
        }),
        createdAtMs: 1,
        creatorIdentityId: "identity:creator",
        creatorSlackUserId: "UCREATOR",
        id: "auto-digest",
        instruction: "Post the digest.",
        kind: "scheduled",
        record: {} as any,
        status: "active",
        teamId: "T123",
      });
    const run = (conversationId: string) =>
      tools({
        app: testApp(),
        conversationId,
        resolveActorIdentity: asActor(undefined),
        source: {
          automationId: "auto-digest",
          kind: "scheduled_automation",
        } as any,
      });
    // Each run's row links its Conversation before the run acts, so later
    // runs know the items that it added.
    const started = (conversationId: string) =>
      recordAutomationExecution(testApp(), "auto-digest", {
        conversationId,
        executionId: `run-${conversationId}`,
      });
    const notice = { questions: ask("Digest needs a look") };

    // A new run has no Actor and no people yet. It assigns the creator of
    // its Automation, and nobody else.
    await conversation("slack:DRUN:1.000003", "DRUN", "private");
    await user("ben@example.com");
    const fresh = await execute(run("slack:DRUN:1.000003").add, notice);
    expect(fresh.item.assignees).toEqual(["ana@example.com"]);
    await expect(
      execute(run("slack:DRUN:1.000003").update, {
        id: fresh.item.id,
        assignees: ["ben@example.com"],
      }),
    ).rejects.toThrow("only to people in its Conversation");

    await started("slack:DRUN:1.000001");
    const added = await execute(run("slack:DRUN:1.000001").add, notice);
    // A later run gets the open questions of earlier runs in its task.
    expect(
      await listOpenAutomationQuestions(testApp().sql.db(), "auto-digest"),
    ).toEqual([{ id: added.item.id, title: "Digest needs a look" }]);
    // Ana took part only in the first run, which added the item.
    const again = await execute(run("slack:DRUN:1.000002").update, {
      id: added.item.id,
      questions: ask("Three entries changed."),
    });
    expect(again.item).toMatchObject({
      body: "Three entries changed.",
      assignees: ["ana@example.com"],
    });

    // A run in a private Conversation cannot write into the public item of
    // an earlier run.
    await conversation("slack:CPUB:1.000009", "CPUB", "public");
    await started("slack:CPUB:1.000009");
    const shared = await execute(run("slack:CPUB:1.000009").add, notice);
    expect(shared.item.visibility).toBe("public");
    await expect(
      execute(run("slack:DRUN:1.000002").update, {
        id: shared.item.id,
        questions: ask("Private detail."),
      }),
    ).rejects.toThrow("A public item changes only from a public Conversation");
  });

  it("assigns the active Participants when a Turn without a person asks", async () => {
    // A dashboard Conversation that Ana started and Ben joined. An event
    // Turn, such as a watched pull request that merged, has a system Actor.
    const ana = await user("ana@example.com");
    const ben = await user("ben@example.com");
    await testApp().stores.conversations.recordActivity({
      actor: { email: "ana@example.com" },
      conversationId: "local:web:shared",
      destination: { platform: "local", conversationId: "local:web:shared" },
      nowMs: Date.parse("2026-10-01T12:00:00.000Z"),
      source: "web",
      visibility: "private",
    });
    await testApp()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: new Date("2026-10-01T12:05:00.000Z"),
        rootConversationId: "local:web:shared",
        userId: ben.id,
      });
    const eventTurn = (conversationId: string) =>
      tools({
        app: testApp(),
        conversationId,
        resolveActorIdentity: asActor(undefined),
        source: { kind: "event" } as any,
      });
    const question = { questions: ask("Close the tracking issue?") };

    const added = await execute(eventTurn("local:web:shared").add, question);
    expect(added.item).toMatchObject({ visibility: "private" });
    expect([...added.item.assignees].sort()).toEqual([ana.email, ben.email]);

    // The person who started it gets no special place. Once Ana
    // leaves, only Ben is assigned.
    await testApp()
      .sql.db()
      .update(juniorConversationParticipants)
      .set({ leftAt: new Date("2026-10-01T12:10:00.000Z") })
      .where(eq(juniorConversationParticipants.userId, ana.id));
    const left = await execute(eventTurn("local:web:shared").add, question);
    expect(left.item.assignees).toEqual([ben.email]);

    // With no Participant, no person would see the item.
    await conversation("slack:CPUB:1.000001", "CPUB", "public");
    await expect(
      execute(eventTurn("slack:CPUB:1.000001").add, question),
    ).rejects.toThrow("Only people answer questions");

    // A Slack app that mentions Junior can have a User, and it is then a
    // Participant. It is not a person, so it gets no item.
    const app = await user("alerts@example.com");
    await conversation("slack:CPUB:1.000002", "CPUB", "public");
    await testApp()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: new Date("2026-10-01T12:05:00.000Z"),
        rootConversationId: "slack:CPUB:1.000002",
        userId: app.id,
      });
    const appTurn = tools({
      app: testApp(),
      actorIsApp: true,
      conversationId: "slack:CPUB:1.000002",
      resolveActorIdentity: asActor(app),
      source: { kind: "slack" } as any,
    });
    const before = await testApp()
      .sql.db()
      .select({ id: juniorInboxItems.id })
      .from(juniorInboxItems);
    await expect(execute(appTurn.add, question)).rejects.toThrow(
      "Only people answer questions",
    );
    expect(
      await testApp()
        .sql.db()
        .select({ id: juniorInboxItems.id })
        .from(juniorInboxItems),
    ).toEqual(before);
  });

  it("lets an agent close an item once, with a reason", async () => {
    await conversation("slack:CPUB:1.000001", "CPUB", "public");
    await conversation("slack:CPUB:1.000002", "CPUB", "public");
    await participant("slack:CPUB:1.000001", await user("ana@example.com"));
    const agent = tools(automationRun("slack:CPUB:1.000001"));
    const added = await execute(agent.add, {
      questions: ask("Pull request needs review"),
    });
    await execute(agent.update, {
      id: added.item.id,
      conversation_ids: ["slack:CPUB:1.000002"],
    });

    await expect(
      execute(agent.update, { id: added.item.id, status: "done" }),
    ).rejects.toThrow("Give a `reason`");
    // The close committed, but its messages did not go out. A retry of the
    // same close sends them.
    await closeInboxItem(testApp().sql.db(), {
      id: added.item.id,
      nowMs: Date.now(),
      reason: "no longer needed: pull request closed",
      status: "dismissed",
    });
    const retry = () =>
      execute(agent.update, {
        id: added.item.id,
        status: "dismissed",
        reason: "no longer needed: pull request closed",
      });
    await retry();
    const closed = await retry();
    expect(closed).not.toHaveProperty("already_closed");
    expect(closed.item).toMatchObject({
      status: "dismissed",
      closed_by: "agent",
      close_reason: "no longer needed: pull request closed",
    });
    // Only the other linked Conversation hears about the close, once.
    const other = await getConversation({
      state: testApp().state,
      conversationId: "slack:CPUB:1.000002",
    });
    expect(
      other?.execution.pendingMessages.map((message) => message.input.text),
    ).toEqual([expect.stringContaining("An agent in another Conversation")]);
    const own = await getConversation({
      state: testApp().state,
      conversationId: "slack:CPUB:1.000001",
    });
    expect(own?.execution.pendingMessages ?? []).toEqual([]);
    // A later close with another status keeps the first close.
    const again = await execute(agent.update, {
      id: added.item.id,
      status: "done",
      reason: "again",
    });
    expect(again).toEqual({ already_closed: true, item: closed.item });
    expect((await execute(agent.search, {})).count).toBe(0);
    expect((await execute(agent.search, { status: "any" })).count).toBe(1);
  });

  it("keeps a person's close when the agent closes the item after them", async () => {
    await conversation("slack:CPUB:1.000001", "CPUB", "public");
    await conversation("slack:CPUB:1.000002", "CPUB", "public");
    const ana = await user("ana@example.com");
    const context = automationRun("slack:CPUB:1.000001");
    const shown: string[] = [];
    const agent = {
      ...tools(context),
      update: createUpdateInboxItemTool(context, {
        ...services(),
        show: async (itemId) => {
          shown.push(itemId);
        },
      }),
    };
    await participant("slack:CPUB:1.000001", ana);
    const added = await execute(agent.add, {
      questions: ask("Approve the entry?"),
    });
    await execute(agent.update, {
      id: added.item.id,
      conversation_ids: ["slack:CPUB:1.000002"],
    });
    // Only the shows after the person's answer count.
    shown.length = 0;
    await actOnInboxItem(testApp(), {
      action: "submit",
      answer: { requestId: added.item.id, values: { q1: ["Yes"] } },
      delivery: { queue, show: async () => {} },
      id: added.item.id,
      user: ana,
    });
    const pending = async () =>
      await Promise.all(
        ["slack:CPUB:1.000001", "slack:CPUB:1.000002"].map(
          async (conversationId) =>
            (
              await getConversation({
                state: testApp().state,
                conversationId,
              })
            )?.execution.pendingMessages ?? [],
        ),
      );
    const answered = await getInboxItem(testApp().sql.db(), added.item.id);
    const before = await pending();

    // Ana answered it, and then the agent closes it, with any status.
    const done = await execute(agent.update, {
      id: added.item.id,
      status: "done",
      reason: "the entry was approved",
    });
    expect(done.already_closed).toBe(true);
    expect(done.item).toMatchObject({
      status: "done",
      closed_by: ana.email,
      answer: { values: { q1: ["Yes"] } },
    });
    expect(done.item).not.toHaveProperty("close_reason");
    const dismissed = await execute(agent.update, {
      id: added.item.id,
      status: "dismissed",
      reason: "no longer needed",
    });
    expect(dismissed).toEqual(done);
    expect(await getInboxItem(testApp().sql.db(), added.item.id)).toEqual(
      answered,
    );
    expect(await pending()).toEqual(before);
    expect(shown).toEqual([]);

    // An edit of a closed item still fails.
    await expect(
      execute(agent.update, { id: added.item.id, questions: ask("New body.") }),
    ).rejects.toThrow("is already closed");
    // A Conversation that cannot change the item still gets that error.
    await conversation("slack:CPRIV:1.000001", "CPRIV", "private");
    const privateAgent = tools({
      app: testApp(),
      conversationId: "slack:CPRIV:1.000001",
      resolveActorIdentity: asActor(ana),
      source: { kind: "slack" } as any,
    });
    await expect(
      execute(privateAgent.update, {
        id: added.item.id,
        status: "done",
        reason: "the entry was approved",
      }),
    ).rejects.toThrow("A public item changes only from a public Conversation");
  });

  it("leaves Automation alerts to core", async () => {
    await conversation("slack:CPUB:1.000001", "CPUB", "public");
    const ana = await user("ana@example.com");
    const agent = tools(automationRun("slack:CPUB:1.000001"));
    await participant("slack:CPUB:1.000001", ana);
    const notice = { questions: ask("Digest failed") };
    // An alert that core added for an Automation of a public channel.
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
        userId: ana.id,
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
        id: "sched_1",
        instruction: "Post the digest.",
        kind: "scheduled",
        record: {} as any,
        status: "active",
        teamId: "T123",
      });
    const alert = await insertInboxItem(testApp(), testApp().sql.db(), {
      assignedToEveryone: false,
      assigneeUserIds: [ana.id],
      body: "Last run failed.",
      conversationIds: [],
      kind: "action",
      nowMs: Date.now(),
      owner: { id: "sched_1", kind: "automation" },
      subject: { id: "sched_1", kind: "automation" },
      title: "Daily digest",
    });
    // An agent's question is its own item, not the Automation's alert.
    const own = await execute(agent.add, notice);
    expect(own.item.id).not.toBe(alert!.id);
    await expect(
      execute(agent.update, {
        id: alert!.id,
        status: "dismissed",
        reason: "fixed",
      }),
    ).rejects.toThrow("It is an Automation alert");
    expect(await getInboxItem(testApp().sql.db(), alert!.id)).toMatchObject({
      status: "open",
    });
  });
});
