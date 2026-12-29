import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectThreadMessages } from "@/threads/message-projection";
import { getInboxItem } from "@/inbox-items/store";
import { mswServer } from "../../msw/server";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { linkSlackUser } from "../../fixtures/slack-user";
import { usersInfoOk } from "../../fixtures/slack/factories/api";

import {
  CARD_TS,
  SHIP_QUESTION,
  THREAD,
  addItem,
  blocksOf,
  buttonValue,
  inboxItemCardHarness,
  setUpInboxItemCards,
  slackThread,
  tearDownInboxItemCards,
} from "../../fixtures/slack/inbox-item-cards";
import { ask } from "../../fixtures/questions";
import { useAppContext } from "../../fixtures/app-context";
import { useAcceptingQueue } from "../../fixtures/accepting-queue";
import { turnInputs } from "../../fixtures/turn-inputs";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

describe("Slack webhook: who answers an Inbox item card", () => {
  beforeEach(setUpInboxItemCards);
  afterEach(tearDownInboxItemCards);

  it("lets only an assignee act on a private item card", async () => {
    const { click } = inboxItemCardHarness(testApp());
    await slackThread(testApp(), THREAD, "private");
    const ana = await linkSlackUser(testApp(), "ana@example.com", "U123");
    await linkSlackUser(testApp(), "ben@example.com", "U456");

    const { item } = await addItem(testApp(), ana, {
      questions: ask("Rotate the deploy key?"),
    });

    const posts = slackApiOutbox.messages();
    expect(posts.map((post) => post.params["channel"])).toEqual(["C123"]);
    expect(blocksOf(posts[0])[0]?.text).toContain(
      "**Decision**: Rotate the deploy key?",
    );

    await click({
      actionId: "junior_review_item:dismiss",
      actionTs: "1712345.0003",
      itemId: item.id,
      userId: "U456",
    });
    expect(slackApiOutbox.calls("chat.postEphemeral")[0]?.params).toMatchObject(
      { text: "Inbox item not found.", user: "U456" },
    );

    await click({
      actionId: "junior_review_item:dismiss",
      actionTs: "1712345.0004",
      itemId: item.id,
      userId: "U123",
    });
    const updates = slackApiOutbox.calls("chat.update");
    expect(updates).toHaveLength(1);
    expect(JSON.stringify(blocksOf(updates[0]))).toContain(
      "ana@example.com dismissed this",
    );
    expect(await turnInputs(testApp())).toEqual([]);
    const saved = projectThreadMessages(
      await testApp().stores.events.loadMessageHistory(THREAD),
    );
    expect(saved.map((message) => message.meta?.reviewItemChanges)).toEqual([
      [{ kind: "dismissed", reviewItemId: item.id }],
    ]);
  });

  it("lets anyone in a public channel answer its question", async () => {
    const { click, interact } = inboxItemCardHarness(testApp(), {
      allowedDomains: ["example.com"],
      allowedEmails: ["ana@example.com", "ben@example.com"],
    });
    const emails: Record<string, string> = {
      U123: "ana@example.com",
      U456: "ben@example.com",
      UGUEST: "guest@contractor.dev",
      UNLISTED: "cat@example.com",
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
    await linkSlackUser(testApp(), "guest@contractor.dev", "UGUEST");
    await linkSlackUser(testApp(), "cat@example.com", "UNLISTED");
    await linkSlackUser(testApp(), "ext@partner.dev", "UEXT");

    const { item } = await addItem(testApp(), ana, {
      questions: [SHIP_QUESTION],
    });
    expect(item.assignees).toEqual(["ana@example.com"]);
    const shipIt = buttonValue(
      slackApiOutbox.messages()[0],
      "junior_review_item:choice:0",
    );
    const choose = (userId: string, actionTs: string, teamId = "T123") =>
      interact({
        type: "block_actions",
        team: { id: "T123" },
        trigger_id: "trigger-1",
        user: { id: userId, team_id: teamId },
        channel: { id: "C123" },
        message: { ts: CARD_TS, thread_ts: "1712345.0001" },
        actions: [
          {
            action_id: "junior_review_item:choice:0",
            action_ts: actionTs,
            type: "button",
            value: shipIt,
          },
        ],
      });

    await choose("UGUEST", "1712345.0002");
    await choose("UNLISTED", "1712345.0004");
    await choose("UEXT", "1712345.0003", "TEXTERNAL");
    expect((await getInboxItem(testApp().sql.db(), item.id))?.status).toBe(
      "open",
    );

    await click({
      actionId: "junior_review_item:answer",
      actionTs: "1712345.0005",
      itemId: item.id,
      userId: "U456",
    });
    const opened = slackApiOutbox.calls("views.open");
    expect(opened).toHaveLength(1);
    const [question] = (opened[0]!.params["view"] as any).blocks;
    expect(question).toMatchObject({
      label: { text: "Decision: Ship release 1.2.3?" },
    });
    expect(question.hint).toBeUndefined();
    await choose("U456", "1712345.0006");

    const closed = await getInboxItem(testApp().sql.db(), item.id);
    expect(closed).toMatchObject({
      closedBy: { email: "ben@example.com" },
      status: "done",
    });
    const inputs = await turnInputs(testApp());
    expect(inputs.map((input) => input.threadId)).toEqual([THREAD]);
    expect(inputs[0]!.payload).toMatchObject({
      actor: { userId: "U456" },
      text: expect.stringContaining("Decision (q1): Ship it"),
    });
  });
});
