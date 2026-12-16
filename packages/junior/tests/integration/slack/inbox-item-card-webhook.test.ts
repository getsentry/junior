import { createAskUserQuestionTool } from "@/inbox/tools/ask-user-question";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  pauseThreadDelivery,
  resumeThreadDelivery,
} from "@/threads/delivery-pause";
import { defineJuniorPlugins } from "@/app";
import { actOnInboxItem } from "@/inbox/actions";
import {
  getInboxItem,
  INBOX_ITEM_REPLIED_REASON,
  insertInboxItem,
} from "@/inbox/store";
import { closeInboxItem } from "@/inbox/close";
import { getThreadWorkState } from "@/chat/task-execution/store";
import { juniorInboxItems } from "@/db/schema";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import { createSlackInboxItemToolServices } from "@/chat/slack/inbox-item-tools";
import { SLACK_MAX_MARKDOWN_CHARS } from "@/chat/slack/limits";
import { mswServer } from "../../msw/server";
import {
  createThreadWorkQueueTestAdapter,
  createSlackAdapterFixture,
} from "../../fixtures/thread-work";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { linkSlackUser } from "../../fixtures/slack-user";
import { usersInfoOk } from "../../fixtures/slack/factories/api";

import {
  OTHER_THREAD,
  SHIP_QUESTION,
  THREAD,
  addItem,
  blocksOf,
  buttonValue,
  inboxItemCardHarness,
  setUpInboxItemCards,
  shipQuestions,
  slackThread,
  tearDownInboxItemCards,
  updateItem,
} from "../../fixtures/slack/inbox-item-cards";
import { patchConfig } from "../../fixtures/config";
import {
  ownedPluginInboxItems,
  TEST_PLUGIN_INBOX_OWNER,
} from "../../fixtures/plugin-inbox-owners";
import { useAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";

const testApp = useAppContext();

describe("Slack webhook: Inbox item cards", () => {
  beforeEach(setUpInboxItemCards);
  afterEach(tearDownInboxItemCards);

  it("closes an item everywhere on the first click in a Slack card", async () => {
    const { click, state } = inboxItemCardHarness(testApp());
    await slackThread(testApp(), THREAD, "public");
    await slackThread(testApp(), OTHER_THREAD, "public");
    const ana = await linkSlackUser(testApp(), "ana@example.com", "U123");
    await linkSlackUser(testApp(), "ben@example.com", "U456");

    const { item } = await addItem(testApp(), undefined, {
      questions: [SHIP_QUESTION],
      thread_ids: [OTHER_THREAD],
    });

    const posts = slackApiOutbox.messages();
    expect(posts.map((post) => post.params["channel"]).sort()).toEqual([
      "C123",
      "C456",
    ]);
    const controls = blocksOf(posts[0]).find(
      (block) => block.type === "actions",
    );
    expect(
      controls?.elements?.map((element) => [element.action_id, element.style]),
    ).toEqual([
      ["junior_review_item:dismiss", undefined],
      ["junior_review_item:choice:0", "primary"],
      ["junior_review_item:choice:1", undefined],
      ["junior_review_item:answer", undefined],
    ]);

    const shipIt = buttonValue(posts[0], "junior_review_item:choice:0");
    const changeChoices = async (labels: string[]) => {
      await updateItem(testApp(), ana, {
        id: item.id,
        questions: shipQuestions(labels),
      });
    };
    await changeChoices(["Hold", "Wait"]);
    await click({
      actionId: "junior_review_item:choice:0",
      actionTs: "1712345.0002",
      itemId: item.id,
      userId: "U123",
      value: shipIt,
    });
    expect(slackApiOutbox.calls("chat.postEphemeral")[0]?.params).toMatchObject(
      { text: "This card changed. Use the updated card.", user: "U123" },
    );
    await changeChoices(["Hold", "Ship it"]);
    const updatesBeforeClose = slackApiOutbox.calls("chat.update").length;

    await Promise.all([
      click({
        actionId: "junior_review_item:choice:0",
        actionTs: "1712345.0003",
        itemId: item.id,
        userId: "U123",
        value: shipIt,
      }),
      click({
        actionId: "junior_review_item:choice:0",
        actionTs: "1712345.0005",
        itemId: item.id,
        userId: "U123",
        value: shipIt,
      }),
    ]);
    await click({
      actionId: "junior_review_item:choice:1",
      actionTs: "1712345.0004",
      itemId: item.id,
      userId: "U456",
      value: buttonValue(posts[0], "junior_review_item:choice:1"),
    });

    const work = await getThreadWorkState({
      conversationId: THREAD,
      state,
    });
    expect(work?.messages).toHaveLength(1);
    expect(work?.messages[0]?.input).toMatchObject({ authorId: "U123" });
    expect(work?.messages[0]?.input.text).toContain(
      `answered inbox item "Ship release 1.2.3?" (${item.id})`,
    );
    expect(work?.messages[0]?.input.text).toContain("Decision (q1): Ship it");
    expect(work?.messages[0]?.input.reviewItemChange).toEqual({
      kind: "submitted",
      reviewItemId: item.id,
    });
    await expect(
      testApp().stores.conversations.getConversationIdByProviderConversation({
        provider: "slack",
        providerConversationId: "1712345.0001",
        providerDestinationId: "C123",
        providerTenantId: "T123",
      }),
    ).resolves.toBe(THREAD);
    const other = await getThreadWorkState({
      conversationId: OTHER_THREAD,
      state,
    });
    expect(other?.messages).toHaveLength(1);
    expect(other?.messages[0]?.input.text).toContain("answered inbox item");
    expect(other?.messages[0]?.input.reviewItemChange).toEqual({
      kind: "submitted",
      reviewItemId: item.id,
    });

    const updates = slackApiOutbox
      .calls("chat.update")
      .slice(updatesBeforeClose);
    expect(
      updates.slice(0, 2).map((update) => update.params["channel"]),
    ).toEqual(expect.arrayContaining(["C123", "C456"]));
    for (const update of updates) {
      const blocks = blocksOf(update);
      expect(blocks.some((block) => block.type === "actions")).toBe(false);
      expect(JSON.stringify(blocks)).toContain(
        "ana@example.com chose *Ship it*",
      );
    }
    expect(
      slackApiOutbox
        .calls("chat.postEphemeral")
        .map((call) => call.params["text"]),
    ).toEqual(["This card changed. Use the updated card."]);
  });

  it("records a click in the Automation run that owns the card thread", async () => {
    const { click, state } = inboxItemCardHarness(testApp());
    const run = "scheduled-automation:auto-1:run-1";
    await testApp().stores.conversations.recordActivity({
      conversationId: run,
      destination: {
        channelId: "C123",
        platform: "slack",
        teamId: "T123",
        threadTs: "1712345.0001",
      },
      nowMs: 1,
      source: "slack",
      visibility: "public",
    });
    await testApp().stores.conversations.bindProviderConversation({
      conversationId: run,
      provider: "slack",
      providerConversationId: "1712345.0001",
      providerDestinationId: "C123",
      providerTenantId: "T123",
    });
    const ana = await linkSlackUser(testApp(), "ana@example.com", "U123");
    const { item } = await addItem(
      testApp(),
      ana,
      {
        questions: [SHIP_QUESTION],
      },
      run,
    );
    const [card] = slackApiOutbox.messages();
    expect(card?.params).toMatchObject({
      channel: "C123",
      thread_ts: "1712345.0001",
    });

    await click({
      actionId: "junior_review_item:choice:0",
      actionTs: "1712345.0003",
      itemId: item.id,
      userId: "U123",
      value: buttonValue(card, "junior_review_item:choice:0"),
    });

    const work = await getThreadWorkState({
      conversationId: run,
      state,
    });
    expect(work?.messages).toHaveLength(1);
    expect(work?.messages[0]?.input).toMatchObject({ authorId: "U123" });
    expect(work?.messages[0]?.input.text).toContain("Decision (q1): Ship it");
  });

  it("gives a click on a plugin kind's action to the plugin, with no Turn", async () => {
    const answers: string[] = [];
    let fails = true;
    const created = await createTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          inboxSubjects: [
            {
              actions: [{ id: "resume", label: "Resume" }],
              kind: "deploy_stopped",
              label: "Deploys stopped",
              owner: TEST_PLUGIN_INBOX_OWNER,
            },
          ],
          manifest: {
            name: "deploys",
            displayName: "Deploys",
            description: "Deploy test plugin",
          },
          hooks: {
            inboxItemAction: ({ action, subject }) => {
              answers.push(`${subject.id}: ${action}`);
              if (fails) throw new Error("deploy API is down");
            },
          },
        }),
      ]),
    });
    const { click, state } = inboxItemCardHarness(created.context);
    await slackThread(created.context, THREAD, "public");
    await linkSlackUser(created.context, "ana@example.com", "U123");
    await ownedPluginInboxItems(created.context, {
      conversationId: THREAD,
      plugin: "deploys",
      show: createInboxItemShow(created.context, createSlackAdapterFixture),
    }).upsert({
      askedIdentityIds: ["identity:U123"],
      assigneeIdentityIds: ["identity:U123"],
      body: "Deploys of `api` stopped after 3 failures.",
      subject: { id: "api", kind: "deploy_stopped" },
    });

    const [card] = slackApiOutbox.messages();
    const text = blocksOf(card)[0]?.text ?? "";
    expect(text).not.toContain("\n");
    expect(text).not.toContain("Deploys of `api` stopped");
    expect(
      blocksOf(card)
        .find((block) => block.type === "actions")
        ?.elements?.map((element) => element.action_id),
    ).toEqual([
      "junior_review_item:dismiss",
      "junior_review_item:action:resume",
    ]);

    const [item] = await created.context.sql
      .db()
      .select()
      .from(juniorInboxItems);
    const resume = (actionTs: string) =>
      click({
        actionId: "junior_review_item:action:resume",
        actionTs,
        itemId: item!.id,
        userId: "U123",
        value: buttonValue(card, "junior_review_item:action:resume"),
      });
    await resume("1712345.0003").catch(() => undefined);
    fails = false;
    await resume("1712345.0004");
    expect(answers).toEqual(["api: resume", "api: resume"]);
    expect(
      await getInboxItem(created.context.sql.db(), item!.id),
    ).toMatchObject({
      closeAction: "resume",
      status: "done",
    });
    const work = await getThreadWorkState({
      conversationId: THREAD,
      state,
    });
    expect(work?.messages ?? []).toEqual([]);
  });

  it("posts one card in a thread that a linked child agent shares", async () => {
    const { click, state } = inboxItemCardHarness(testApp());
    await slackThread(testApp(), THREAD, "public");
    const child = "agent:card-child";
    await testApp().stores.conversations.createChild({
      childConversationId: child,
      kind: "thread",
      nowMs: 1,
      parentConversationId: THREAD,
      source: "internal",
    });
    const ana = await linkSlackUser(testApp(), "ana@example.com", "U123");
    const input = {
      questions: [SHIP_QUESTION],
    };
    const added = await addItem(testApp(), ana, input, child);
    const { item } = await updateItem(testApp(), ana, {
      id: added.item.id,
      thread_ids: [child, THREAD],
    });
    expect(item).toMatchObject({ thread_ids: [child, THREAD] });
    const cards = slackApiOutbox.messages();
    expect(cards).toHaveLength(1);

    await click({
      actionId: "junior_review_item:choice:0",
      actionTs: "1712345.0003",
      itemId: item.id,
      userId: "U123",
      value: buttonValue(cards[0], "junior_review_item:choice:0"),
    });

    const work = await getThreadWorkState({
      conversationId: THREAD,
      state,
    });
    expect(work?.messages).toHaveLength(1);
    expect(work?.messages[0]?.input).toMatchObject({ authorId: "U123" });
  });

  it("posts no card in a detached thread until it attaches again", async () => {
    inboxItemCardHarness(testApp());
    await slackThread(testApp(), THREAD, "public");
    const child = "agent:detached-child";
    await testApp().stores.conversations.createChild({
      childConversationId: child,
      kind: "thread",
      nowMs: 1,
      parentConversationId: THREAD,
      source: "internal",
    });
    await pauseThreadDelivery(testApp(), THREAD);
    const ana = await linkSlackUser(testApp(), "ana@example.com", "U123");
    const input = {
      questions: [SHIP_QUESTION],
    };
    const { item } = await addItem(testApp(), ana, input, child);
    await updateItem(testApp(), ana, {
      id: item.id,
      thread_ids: [child, THREAD],
    });
    expect(slackApiOutbox.messages()).toHaveLength(0);

    await resumeThreadDelivery(testApp(), THREAD);
    await updateItem(testApp(), ana, {
      id: item.id,
      questions: [{ ...SHIP_QUESTION, question: "Ship release 1.2.3 now?" }],
    });
    expect(slackApiOutbox.messages()).toHaveLength(1);
  });

  it("shows each question of a card with its own choices", async () => {
    inboxItemCardHarness(testApp());
    await slackThread(testApp(), THREAD, "public");
    await linkSlackUser(testApp(), "ana@example.com", "U123");
    await addItem(testApp(), undefined, {
      questions: [
        {
          question: "When should the rollout start?",
          header: "Window",
          options: [
            {
              label: "Tuesday 02:00 UTC (Recommended)",
              description: "The quietest hour.",
            },
            { label: "Thursday 02:00 UTC", description: "After the freeze." },
          ],
        },
        {
          question: "Which regions go first?",
          header: "Regions",
          multiSelect: true,
          options: [
            { label: "us", description: "Most traffic." },
            { label: "eu", description: "Least traffic." },
          ],
        },
      ],
    });

    const [post] = slackApiOutbox.messages();
    const text = blocksOf(post).find(
      (block) => block.type === "markdown",
    )?.text;
    expect(text).toContain("**Window**: When should the rollout start?");
    expect(text).toContain("Tuesday 02:00 UTC (suggested), Thursday 02:00 UTC");
    expect(text).toContain("**Regions**: Which regions go first?");
    expect(
      blocksOf(post)
        .find((block) => block.type === "actions")
        ?.elements?.map((element) => element.action_id),
    ).toEqual(["junior_review_item:dismiss", "junior_review_item:answer"]);
  });

  it("leaves the body and related links of a stored item off its card", async () => {
    const configured = patchConfig(testApp(), {
      dashboard: { baseURL: "https://junior.example" },
    });
    inboxItemCardHarness(configured);
    await slackThread(configured, THREAD, "public");
    await slackThread(configured, OTHER_THREAD, "public");
    const related = [
      { label: "Canary [errors]", url: "https://example.com/canary" },
      { label: "Checkout latency", conversationId: OTHER_THREAD },
    ];
    const show = createInboxItemShow(configured);
    const stored = [
      {
        body: "The canary is green.",
        kind: "action" as const,
        request: {
          question: "Ship release 1.2.3?",
          fields: [
            {
              id: "decision",
              kind: "choice" as const,
              label: "Decision",
              options: [{ label: "Ship it" }, { label: "Hold" }],
            },
          ],
          related,
        },
        title: "Roll out payments-v42?",
      },
      {
        body: "All regions are on payments-v42.",
        kind: "notice" as const,
        request: { related },
        title: "payments-v42 rolled out",
      },
    ];
    for (const [index, item] of stored.entries()) {
      const added = await insertInboxItem(configured, configured.sql.db(), {
        ...item,
        assignedToEveryone: true,
        assigneeUserIds: [],
        conversationIds: [THREAD],
        nowMs: Date.now(),
        owner: { id: THREAD, kind: "conversation" },
        subject: { id: `ask:legacy-${index}`, kind: "question" },
      });
      await show(added!.id);
    }

    const thread = `https://junior.example/conversations/${encodeURIComponent(OTHER_THREAD)}`;
    const lines = slackApiOutbox.messages().map((post) => {
      const markdown = blocksOf(post).find(
        (block) => block.type === "markdown",
      );
      return markdown?.text;
    });
    expect(lines[0]).toMatch(
      /^\*\*Roll out payments-v42\?\*\*\n\nShip release/,
    );
    expect(lines[1]).toBe("**payments-v42 rolled out**");
    for (const line of lines) {
      expect(line).not.toContain("Related:");
      expect(line).not.toContain(thread);
    }
  });

  it("orders a card Dismiss, Snooze, then the answer, with Snooze in the dashboard", async () => {
    const configured = patchConfig(testApp(), {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    inboxItemCardHarness(configured);
    await slackThread(configured, THREAD, "public");
    await linkSlackUser(configured, "ana@example.com", "U123");
    const { item } = await addItem(configured, undefined, {
      questions: [SHIP_QUESTION],
    });

    const [post] = slackApiOutbox.messages();
    const controls = blocksOf(post).find((block) => block.type === "actions");
    expect(
      controls?.elements?.map((element) => [
        element.action_id,
        element.url ?? null,
      ]),
    ).toEqual([
      ["junior_review_item:dismiss", null],
      [
        "junior_review_item:snooze",
        `https://junior.example.com/inbox?item=${encodeURIComponent(item.id)}&snooze=1`,
      ],
      ["junior_review_item:choice:0", null],
      ["junior_review_item:choice:1", null],
      ["junior_review_item:answer", null],
    ]);
  });

  it("keeps a long answer inside the Slack limits of a card", async () => {
    const configured = patchConfig(testApp(), {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    const { queue } = inboxItemCardHarness(configured);
    await slackThread(configured, THREAD, "public");
    const ana = await linkSlackUser(configured, "ana@example.com", "U123");
    const { item } = await addItem(configured, ana, {
      questions: [SHIP_QUESTION],
    });

    await actOnInboxItem(configured, {
      action: "submit",
      answer: { requestId: item.id, other: "x".repeat(3_000), values: {} },
      delivery: { queue, show: createInboxItemShow(configured) },
      id: item.id,
      user: ana,
    });

    const [update] = slackApiOutbox.calls("chat.update");
    const context = blocksOf(update).find((block) => block.type === "context");
    const texts = (context?.elements ?? []).map(
      (element) => element.text as string,
    );
    expect(texts).toEqual([
      expect.stringContaining("ana@example.com answered"),
      expect.stringContaining("|Open in the Inbox>"),
    ]);
    for (const text of texts) expect(text.length).toBeLessThanOrEqual(3_000);
  });

  it("shows every question of a long ask within Slack's markdown limit", async () => {
    inboxItemCardHarness(testApp());
    await slackThread(testApp(), THREAD, "public");
    await linkSlackUser(testApp(), "ana@example.com", "U123");
    const question = (id: string) =>
      `Which checks of ${id} should block the release? `.repeat(22).trim();
    await addItem(testApp(), undefined, {
      questions: ["a", "b", "c", "d"].map((id) => ({
        question: question(id),
        header: `Checks ${id}`,
        multiSelect: true,
        options: Array.from({ length: 4 }, (_, index) => ({
          label: `Check ${index} of ${id}`.padEnd(75, "."),
          description: "Pick it when this check must pass. ".repeat(5).trim(),
        })),
      })),
    });

    const [post] = slackApiOutbox.messages();
    const markdown = blocksOf(post).find((block) => block.type === "markdown");
    expect(markdown?.text?.length).toBeLessThanOrEqual(
      SLACK_MAX_MARKDOWN_CHARS,
    );
    expect(markdown?.text).toContain(question("a"));
    expect(markdown?.text).toContain("Check 3 of d");
  });

  it("keeps a question open when the person who replies may not answer it", async () => {
    const { reply, state } = inboxItemCardHarness(testApp(), {
      allowedDomains: ["example.com"],
    });
    const emails: Record<string, string> = {
      U123: "ana@example.com",
      U456: "ben@example.com",
      UOUT: "someone@contractor.dev",
    };
    mswServer.use(
      http.post("https://slack.com/api/users.info", async ({ request }) => {
        const user = new URLSearchParams(await request.text()).get("user")!;
        return HttpResponse.json(
          usersInfoOk({ userId: user, email: emails[user] }),
        );
      }),
    );
    await slackThread(testApp(), THREAD, "public");
    const ana = await linkSlackUser(testApp(), "ana@example.com", "U123");
    await linkSlackUser(testApp(), "ben@example.com", "U456");

    const { item } = await addItem(testApp(), ana, {
      questions: [SHIP_QUESTION],
    });
    expect(item.assignees).toEqual(["ana@example.com"]);

    await reply("U456", "1712345.0003");
    expect((await getInboxItem(testApp().sql.db(), item.id))?.status).toBe(
      "open",
    );

    const unassignedTool = createAskUserQuestionTool(
      {
        app: testApp(),
        conversationId: THREAD,
        resolveActorIdentity: async () => ({
          identity: { id: "identity:slack:UNOUSER" } as any,
        }),
        source: { kind: "slack" } as any,
      },
      createSlackInboxItemToolServices(
        testApp(),
        createThreadWorkQueueTestAdapter,
      ),
    ) as any;
    const unassigned = await unassignedTool.execute(
      unassignedTool.prepareArguments({ questions: [SHIP_QUESTION] }),
      {},
    );
    expect(unassigned.item.assignees).toEqual([]);
    await state.subscribe(THREAD);
    await reply("UOUT", "1712345.0006", { mention: false });
    mswServer.use(
      http.post("*/decision-model", async ({ request }) => {
        const { questions } = (await request.json()) as {
          questions: Record<string, unknown>;
        };
        return HttpResponse.json({
          answers: Object.fromEntries(
            Object.keys(questions).map((key) => [
              key,
              { type: "choice", choice: "answers" },
            ]),
          ),
        });
      }),
    );
    await reply("U456", "1712345.0007", { mention: false });
    expect(
      (await getInboxItem(testApp().sql.db(), unassigned.item.id))?.status,
    ).toBe("open");

    const work = await getThreadWorkState({
      conversationId: THREAD,
      state,
    });
    expect(work?.messages.map((message) => message.input.authorId)).toEqual([
      "U456",
      "U456",
    ]);
    expect(slackApiOutbox.calls("chat.update")).toHaveLength(0);
  });

  it("lets the assignee of an open question answer it without a mention, while it stays open", async () => {
    const { reply, state } = inboxItemCardHarness(testApp());
    await slackThread(testApp(), THREAD, "public");
    const ana = await linkSlackUser(testApp(), "ana@example.com", "U123");
    const { item } = await addItem(testApp(), ana, {
      questions: [SHIP_QUESTION],
    });
    await state.subscribe(THREAD);
    mswServer.use(
      http.post("*/decision-model", async ({ request }) => {
        const { questions } = (await request.json()) as {
          questions: Record<string, unknown>;
        };
        return HttpResponse.json({
          answers: Object.fromEntries(
            Object.keys(questions).map((key) => [
              key,
              { type: "choice", choice: "answers" },
            ]),
          ),
        });
      }),
    );

    await reply("U456", "1712345.0002", { mention: false });
    await reply("U123", "1712345.0003", { mention: false });
    await reply("U123", "1712345.0004", { mention: false });

    expect((await getInboxItem(testApp().sql.db(), item.id))?.status).toBe(
      "done",
    );
    const work = await getThreadWorkState({
      conversationId: THREAD,
      state,
    });
    expect(work?.messages.map((message) => message.input.authorId)).toEqual([
      "U123",
      "U123",
    ]);
  });

  it("delivers a question that a reply closed again when the reply is retried", async () => {
    const { postInDashboard, queue } = inboxItemCardHarness(testApp());
    await slackThread(testApp(), THREAD, "public");
    await slackThread(testApp(), OTHER_THREAD, "public");
    const ana = await linkSlackUser(testApp(), "ana@example.com", "U123");
    const { item } = await addItem(testApp(), ana, {
      questions: [SHIP_QUESTION],
      thread_ids: [OTHER_THREAD],
    });
    await closeInboxItem(testApp().sql.db(), {
      answer: {
        other: "Hold, the tests are red.",
        requestId: item.id,
        values: {},
      },
      closedByUserId: ana.id,
      id: item.id,
      nowMs: Date.now(),
      reason: INBOX_ITEM_REPLIED_REASON,
      status: "done",
    });

    expect((await postInDashboard(ana)).status).toBe(200);
    expect(
      JSON.stringify(blocksOf(slackApiOutbox.calls("chat.update").at(-1))),
    ).toContain("ana@example.com replied in the thread");
    expect(
      queue.sentRecords().map((record) => record.conversationId),
    ).toContain(OTHER_THREAD);
  });
});
