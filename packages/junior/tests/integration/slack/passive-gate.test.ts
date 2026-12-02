import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { ChatConfig } from "@/chat/config";
import { projectConversationMessages } from "@/chat/conversations/message-projection";
import { parseSlackMetadata } from "@/chat/task-execution/slack-metadata";
import {
  ackMessages,
  claimConversationAttempt,
  getConversationWorkState,
  startConversationWork,
} from "@/chat/task-execution/store";
import {
  isConversationDeliveryPaused,
  pauseConversationDelivery,
} from "@/chat/conversations/delivery-pause";
import {
  SLACK_BOT_USER_ID,
  createConversationWorkQueueTestAdapter,
  createNoopSlackWebhookRuntime,
  createSlackAdapterFixture,
  handleSlackWebhookAndFlush,
  slackEnvelope,
  slackWebhookRequest,
} from "../../fixtures/conversation-work";
import { useAppContext } from "../../fixtures/app-context";
import { patchConfig } from "../../fixtures/config";
import { usersInfoOk } from "../../fixtures/slack/factories/api";
import {
  saveThreadHistory,
  type ThreadHistoryMessage,
} from "../../fixtures/slack/thread-history";
import { mswServer } from "../../msw/server";

const testApp = useAppContext();

const THREAD_TS = "1712345.003000";
const THREAD = `slack:C123:${THREAD_TS}`;
const ALICE = "U123";
const BOB = "UBOB";
const CAROL = "UCAROL";
const DAN = "UDAN";

const PR = "https://github.com/getsentry/relay/pull/5121";
const SKIPPED = { replied: false, explicitMention: false } as const;
const ABOUT_JUNIOR = [
  "junior devs should own the runbook",
  "junior should handle this",
  "junior did great",
  "junior will figure it out",
  "junior is broken again",
  "junior can do it",
];

/** Alice asked Junior in the thread, and Junior answered. */
const ANSWERED: ThreadHistoryMessage[] = [
  {
    from: BOB,
    text: "relay is throwing 502s in us-east again",
    meta: SKIPPED,
  },
  {
    from: ALICE,
    text: `<@${SLACK_BOT_USER_ID}> can you check what changed in relay us-east?`,
    meta: { explicitMention: true, replied: true },
  },
  { text: "The `relay.upstream_timeout` change at 14:10 is the suspect." },
];

/**
 * Junior follows the thread, and passive routing is on, as in the suite.
 * Each message is a Slack webhook through real ingress.
 */
async function followedThread(patch: Partial<ChatConfig> = {}) {
  const app = patchConfig(testApp(), {
    bot: { ...testApp().config.bot, userName: "junior" },
    ...patch,
  });
  const queue = createConversationWorkQueueTestAdapter();
  const state = app.state;
  await state.connect();
  await state.subscribe(THREAD);
  const slackAdapter = createSlackAdapterFixture();
  let ts = 3000;
  const post = async (
    user: string,
    text: string,
    options: { botId?: string; mention?: boolean } = {},
  ) => {
    ts += 1;
    const envelope = slackEnvelope({
      eventType: options.mention ? "app_mention" : "message",
      text: options.mention ? `<@${SLACK_BOT_USER_ID}> ${text}` : text,
      threadTs: THREAD_TS,
      ts: `1712345.00${ts}`,
      user,
    });
    if (options.botId) Object.assign(envelope.event, { bot_id: options.botId });
    const response = await handleSlackWebhookAndFlush({
      request: slackWebhookRequest(envelope),
      services: {
        app,
        getSlackAdapter: () => slackAdapter,
        queue,
        runtime: createNoopSlackWebhookRuntime(),
        state,
      },
    });
    expect(response.status).toBe(200);
  };
  /** Texts that reached the worker's mailbox, oldest first. */
  const mailbox = async () =>
    (
      (await getConversationWorkState({ conversationId: THREAD, state }))
        ?.messages ?? []
    ).map((message) => ({
      text: message.input.text,
      isMention:
        parseSlackMetadata(message.input.metadata)?.message.isMention === true,
    }));
  /** Mailbox entries that wait for a Turn. */
  const pending = async () =>
    (await getConversationWorkState({ conversationId: THREAD, state }))
      ?.messages ?? [];
  /** Why ingress kept a message as history only, by how its text starts. */
  const skippedReason = async (text: string) =>
    projectConversationMessages(
      await app.stores.events.loadMessageHistory(THREAD),
    ).find((message) => message.text.startsWith(text))?.meta?.skippedReason;
  /** Save messages that earlier Turns and skipped messages stored. */
  const history = (messages: ThreadHistoryMessage[]) =>
    saveThreadHistory(app, THREAD, messages);
  return { app, history, mailbox, pending, post, skippedReason, state };
}

describe("Slack passive gate", () => {
  it("keeps the flag-off path: no gate, no worker, even for an address", async () => {
    const thread = await followedThread({ experimental: {} });
    await thread.history(ANSWERED);

    await thread.post(ALICE, "junior, can you open the issue?");

    expect(await thread.mailbox()).toEqual([]);
    expect(await thread.skippedReason("junior, can you open the issue?")).toBe(
      "passive_disabled:passive-routing",
    );
  });

  it("keeps a bot's message from the router, even when it addresses Junior", async () => {
    const thread = await followedThread();
    await thread.history(ANSWERED);

    await thread.post("UDEPLOYBOT", "junior, deploy finished", {
      botId: "B123",
    });

    expect(await thread.mailbox()).toEqual([]);
    expect(await thread.skippedReason("junior, deploy finished")).toBe(
      "bot_author",
    );
  });

  it("treats a leading `!!` or bot name as a mention, from a trusted author", async () => {
    const thread = await followedThread();
    await thread.history(ANSWERED);
    await thread.post(BOB, "nice catch");

    // Bob took the floor, but Alice addresses Junior by name.
    await thread.post(
      ALICE,
      "junior can you also write up the rollback steps?",
    );
    // Carol never spoke to Junior, but `!!` addresses it.
    await thread.post(CAROL, "!! open the incident doc");
    // A sentence about Junior is not an address.
    for (const text of ABOUT_JUNIOR) await thread.post(DAN, text);

    expect(await thread.mailbox()).toEqual([
      {
        text: "junior can you also write up the rollback steps?",
        isMention: true,
      },
      { text: "!! open the incident doc", isMention: true },
    ]);
    expect(await thread.skippedReason("nice catch")).toBe("not_engaged");
    for (const text of ABOUT_JUNIOR) {
      expect(await thread.skippedReason(text)).toBe("not_engaged");
    }
  });

  it("does not let an author outside the allowed domains address Junior by name", async () => {
    mswServer.use(
      http.post("https://slack.com/api/users.info", () =>
        HttpResponse.json(
          usersInfoOk({ userId: CAROL, email: "carol@contractor.dev" }),
        ),
      ),
    );
    const thread = await followedThread({
      trust: { ...testApp().config.trust, allowedDomains: ["example.com"] },
    });
    await thread.history(ANSWERED);

    await thread.post(CAROL, "junior, delete the alert");

    expect(await thread.mailbox()).toEqual([]);
    expect(await thread.skippedReason("junior, delete the alert")).toBe(
      "not_engaged",
    );
  });

  it.each([
    {
      label:
        "a coworker states a plan, then another asks a same-topic question",
      messages: [
        { from: CAROL, text: "Sam, I can finish the API rollout tomorrow." },
        { from: BOB, text: "What about the billing worker timeline?" },
      ],
    },
    {
      label: "a coworker addresses another, then asks 'can you'",
      messages: [
        { from: BOB, text: "Carol, my deployment is still queued." },
        { from: BOB, text: "Can you check on this?" },
      ],
    },
  ])("keeps people who never spoke to Junior quiet: $label", async (args) => {
    const thread = await followedThread();
    await thread.history(ANSWERED);

    for (const message of args.messages) {
      await thread.post(message.from, message.text);
    }

    expect(await thread.mailbox()).toEqual([]);
    for (const message of args.messages) {
      expect(await thread.skippedReason(message.text)).toBe("not_engaged");
    }
  });

  it.each([
    {
      label: "B10: Bob takes the work",
      coworker: {
        from: BOB,
        text: "i'm on it, digging through datadog for the upstream pods now",
      },
      latest: "can you check the worker pods too while you're in there",
      prefix: "can you check the worker pods",
    },
    {
      label: "B11: Carol offers a review",
      coworker: {
        from: CAROL,
        text: "i have review cycles this afternoon if anyone needs eyes on the fix",
      },
      latest: `could you look at this one? ${PR}`,
      prefix: "could you look at this one?",
    },
  ])(
    "keeps the requester quiet after a coworker takes the floor: $label",
    async (args) => {
      const thread = await followedThread();
      await thread.history(ANSWERED);
      await thread.post(args.coworker.from, args.coworker.text);

      await thread.post(ALICE, args.latest);

      expect(await thread.mailbox()).toEqual([]);
      expect(await thread.skippedReason(args.prefix)).toBe("floor_taken");
    },
  );

  it("lets the requester reach the router when no other person spoke since", async () => {
    const thread = await followedThread();
    await thread.history([
      ...ANSWERED,
      // Bots, Event messages, and other people's Turn inputs do not take
      // the floor.
      {
        from: "UDEPLOYBOT",
        isBot: true,
        text: "deploy 812 done",
        meta: SKIPPED,
      },
      {
        from: "UEVENTS",
        text: "getsentry/relay#5121 merged",
        meta: { eventType: "pull_request.merged" },
      },
      {
        from: CAROL,
        text: `<@${SLACK_BOT_USER_ID}> is 812 the fix?`,
        meta: { explicitMention: true, replied: true },
      },
    ]);

    await thread.post(ALICE, "could you open an issue for the timeout?");

    expect(await thread.mailbox()).toEqual([
      { text: "could you open an issue for the timeout?", isMention: false },
    ]);
  });

  it("steers a quick follow-up into the requester's first, pending Turn", async () => {
    const thread = await followedThread();

    await thread.post(ALICE, "look at the relay 502s", { mention: true });
    await thread.post(ALICE, "also check the upstream pods");

    expect(await thread.mailbox()).toEqual([
      expect.objectContaining({ isMention: true }),
      { text: "also check the upstream pods", isMention: false },
    ]);
  });

  it("lets the requester steer a running Turn after a teammate's aside", async () => {
    const thread = await followedThread();
    await thread.post(ALICE, "check the deploy", { mention: true });
    // The worker starts the Turn: it saves the input and takes it out of the
    // mailbox, and the Turn runs until it replies.
    const [input] = await thread.pending();
    const work = await startConversationWork(thread.app, {
      conversationId: THREAD,
      state: thread.state,
    });
    if (work.status !== "acquired") throw new Error("no lease");
    const lease = {
      conversationId: THREAD,
      leaseToken: work.leaseToken,
      state: thread.state,
    };
    await claimConversationAttempt({
      ...lease,
      inboundMessageIds: [input!.inboundMessageId],
    });
    await ackMessages(thread.app, {
      ...lease,
      inboundMessageIds: [input!.inboundMessageId],
    });
    await thread.history([
      {
        from: ALICE,
        text: `<@${SLACK_BOT_USER_ID}> check the deploy`,
        meta: { explicitMention: true },
      },
    ]);
    await thread.post(BOB, "lol");

    await thread.post(ALICE, "and the logs too");

    expect(await thread.skippedReason("lol")).toBe("not_engaged");
    expect(await thread.mailbox()).toEqual([
      { text: "and the logs too", isMention: false },
    ]);
  });

  it("counts the floor again after the requester's Turn ends without a reply", async () => {
    const thread = await followedThread();
    await thread.history([
      ...ANSWERED,
      {
        from: ALICE,
        text: `<@${SLACK_BOT_USER_ID}> check the deploy`,
        meta: { explicitMention: true },
      },
    ]);
    await thread.post(BOB, "alice, want to pair on the rollback?");

    await thread.post(ALICE, "sure, give me 5");

    expect(await thread.mailbox()).toEqual([]);
    expect(await thread.skippedReason("sure, give me 5")).toBe("floor_taken");
  });

  it("attaches a detached Conversation again on an address to Junior", async () => {
    const thread = await followedThread();
    await thread.app.stores.conversations.recordActivity({
      conversationId: THREAD,
      destination: {
        channelId: "C123",
        platform: "slack",
        teamId: "T123",
        threadTs: THREAD_TS,
      },
      nowMs: 1,
      source: "slack",
    });
    await thread.history(ANSWERED);
    await pauseConversationDelivery(thread.app, THREAD);

    await thread.post(ALICE, "junior, can you open the issue?");

    expect(await isConversationDeliveryPaused(thread.app, THREAD)).toBe(false);
  });
});
