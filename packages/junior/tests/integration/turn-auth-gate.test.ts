import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopThreadTree } from "@/threads/session-stop";
import { buildSlackInboundMessage } from "@/chat/task-execution/slack-work";
import type { InboundMessage } from "@/chat/task-execution/state";
import { ThreadImpl as SlackThreadImpl } from "chat";
import { createSlackAdapterFixture } from "../fixtures/thread-work";
import { getWebAuthorization } from "@/threads/web-authorization";
import { authorizationCompletedText } from "@/chat/pi/thread-events";
import { publishTurnEnded } from "@/core/turn/ended";
import { clearWait } from "@/core/turn/wait";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema";
import { appendCoreInboundMessage } from "@/turn-steps/ingress";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { patchConfig } from "../fixtures/config";
import { createAssistantMessage } from "../fixtures/model-stream";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { createTestMessage } from "../fixtures/slack-harness";
import { resetTestEnv } from "../fixtures/stub-env";
import { ACTOR, type TurnHarness } from "../fixtures/turn-harness";
import {
  bash,
  bashCallReply,
  createSignInHarness,
  createSignInHelpers,
  egressBash,
  expectNoSlackPosts,
  LINK_TTL_MS,
  PROVIDER,
  REASON,
  resetSignInTest,
  WEB_ACTOR,
} from "../fixtures/turn-sign-in";
import type { AppContext } from "@/app/context";

// The app with the eval OAuth provider, which resetSignInTest builds.
let app: AppContext;
const testApp = () => app;

// The core sign-in gate: the link, the request, the wait, and what a
// Turn's end leaves.

let harness: TurnHarness;
const {
  linkState,
  conversationStatus,
  authorizationRequests,
  toolResults,
  sendFromWeb,
  webPrompt,
} = createSignInHelpers(testApp, () => harness);

async function startHarness(
  tool?: Parameters<typeof createSignInHarness>[1],
  afterGate?: Parameters<typeof createSignInHarness>[2],
): Promise<void> {
  harness = await createSignInHarness(testApp(), tool, afterGate);
}

/**
 * A mention from another app's bot through core's Slack ingress. The stored
 * message is the Chat SDK's serialized form, which sets `author.isBot`.
 */
async function sendFromSlackBot() {
  const userId = "U_OTHER_BOT";
  const { teamId, channelId, threadTs } = harness.location;
  const message = createTestMessage({
    text: "List the issues.",
    slackThreadId: `slack:${channelId}:${threadTs}`,
    author: { userId, isBot: true },
    isMention: true,
    raw: { channel: channelId, ts: threadTs, bot_id: "B_OTHER" },
  });
  const slackThread = new SlackThreadImpl({
    adapter: createSlackAdapterFixture(),
    stateAdapter: testApp().state,
    id: `slack:${channelId}:${threadTs}`,
    channelId,
    currentMessage: message,
    initialMessage: message,
    isDM: false,
  });
  const built = buildSlackInboundMessage(testApp(), {
    conversationId: harness.conversationId,
    installation: { teamId },
    message,
    receivedAtMs: Date.now(),
    route: "mention",
    slackThread,
  });
  const inbound: InboundMessage = {
    ...built,
    input: {
      ...built.input,
      authorIdentityId: await harness.addActor(),
    },
  };
  await appendCoreInboundMessage(harness.withAppQueue(testApp()), inbound, {
    conversationStore: testApp().stores.conversations,
  });
  await harness.runUntilIdle();
  const turnId = await harness.inputTurn({
    inputId: "",
    idempotencyKey: inbound.inboundMessageId,
  });
  if (!turnId) throw new Error("the bot's input has no Turn");
  return { turnId };
}

describe("the sign-in gate of a core Turn", () => {
  beforeEach(async () => {
    app = await resetSignInTest();
  });
  afterEach(() => resetTestEnv());

  it("sends the person a private link, records the request, and waits for the sign-in", async () => {
    await startHarness(({ credentialContext }) =>
      egressBash(testApp(), credentialContext),
    );
    await setModelReplies([bashCallReply()]);
    const before = Date.now();
    const { turnId } = await harness.send({ text: "List my issues." });

    await harness.runUntilIdle();

    const turn = await harness.turn(turnId);
    expect(turn).toMatchObject({ state: "waiting", waitReasons: [REASON] });
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(1);
    // As main, the thread gets a notice that names the request.
    expect(
      slackApiOutbox.calls("chat.postMessage").map((call) => ({
        thread: call.params["thread_ts"],
        text: call.params["text"],
      })),
    ).toEqual([
      {
        thread: harness.location.threadTs,
        text: `<@${ACTOR.userId}> I need access to your Eval OAuth account to continue. I sent you a private link.\n\n*Why:* List my issues.`,
      },
    ]);
    await expect(authorizationRequests()).resolves.toEqual([
      {
        type: "authorization_requested",
        kind: "plugin",
        provider: PROVIDER,
        actorId: ACTOR.userId,
        authorizationId: `${turnId}:plugin:${PROVIDER}`,
        delivery: "private_link_sent",
        turnId,
        // The plugin manifest's OAuth scope, which egress names.
        scope: "read",
        expiresAtMs: expect.any(Number),
      },
    ]);
    const [request] = await authorizationRequests();
    if (request?.type !== "authorization_requested")
      throw new Error("no request");
    expect(request.expiresAtMs).toBeGreaterThanOrEqual(before + LINK_TTL_MS);
    expect(request.expiresAtMs).toBeLessThanOrEqual(Date.now() + LINK_TTL_MS);
    await expect(toolResults()).resolves.toEqual([
      expect.objectContaining({
        isError: false,
        content: [
          // The command's own output, with no copy of the signal.
          {
            type: "text",
            text: JSON.stringify({
              cwd: "/vercel/sandbox",
              exit_code: 22,
              stderr: "",
              stdout:
                "junior-auth-required provider=eval-oauth grant=default access=read 401 unauthorized\nNo eval-oauth credentials available.",
            }),
          },
          {
            type: "text",
            text: "Eval OAuth needs the person to sign in: a request from the Sandbox had no Eval OAuth access while this command ran, so the commands that used Eval OAuth failed. The runtime sent them a private sign-in link. The Turn waits until they sign in. If the person writes again before they sign in and does not drop the request, run one of those commands again to keep waiting. After they sign in, run the failed commands again and answer their newest request.",
          },
        ],
      }),
    ]);
  });

  it("keeps the link and the reason when the same Turn needs the same sign-in again", async () => {
    await startHarness();
    await setModelReplies([bashCallReply("call-1"), bashCallReply("call-2")]);
    const { turnId } = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();

    // A follow-up of the same person joins the waiting Turn and runs it.
    await harness.send({ text: "Any news?" });
    await harness.runUntilIdle();

    await expect(modelCalls()).resolves.toHaveLength(2);
    const second = await harness.turn(turnId);
    expect(second).toMatchObject({ state: "waiting", waitReasons: [REASON] });
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(1);
    await expect(authorizationRequests()).resolves.toHaveLength(1);
    expect((await toolResults()).at(-1)).toMatchObject({
      content: [
        { text: "401 Unauthorized" },
        {
          text: "Eval OAuth needs the person to sign in: a request from the Sandbox had no Eval OAuth access while this command ran, so the commands that used Eval OAuth failed. The private sign-in link that they already have still works. The Turn waits until they sign in. If the person writes again before they sign in and does not drop the request, run one of those commands again to keep waiting. After they sign in, run the failed commands again and answer their newest request.",
        },
      ],
    });
  });

  it("keeps each call's output and sends one link when calls of one step ran during the same sign-in signal", async () => {
    // Egress records one signal per session, so a test run that overlaps
    // the request with no credential gets the signal too. Both calls hold
    // their result until the other has one, so their gates run together.
    let arrived = 0;
    let release!: () => void;
    const together = new Promise<void>((resolve) => (release = resolve));
    await startHarness(() => ({
      ...bash,
      async execute(args, context) {
        const result = await bash.execute(args, context);
        if (++arrived === 2) release();
        await together;
        const output =
          (args as { command?: string }).command === "pnpm test"
            ? "12 tests passed"
            : "401 Unauthorized";
        return { ...result, content: [{ type: "text", text: output }] };
      },
    }));
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: [
          { name: "bash", arguments: { command: "pnpm test" }, id: "call-1" },
          {
            name: "bash",
            arguments: { command: "gh issue list" },
            id: "call-2",
          },
        ],
      }),
    ]);
    const { turnId } = await harness.send({ text: "Test and list issues." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [REASON],
    });
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(1);
    expect(slackApiOutbox.calls("chat.postMessage")).toHaveLength(1);
    await expect(authorizationRequests()).resolves.toHaveLength(1);
    const results = await toolResults();
    expect(
      results.map(({ content }) =>
        content.map((part) => (part.type === "text" ? part.text : part.type)),
      ),
    ).toEqual([
      ["12 tests passed", expect.stringContaining("Eval OAuth needs")],
      ["401 Unauthorized", expect.stringContaining("Eval OAuth needs")],
    ]);
  });

  it("continues with main's note that the sign-in completed when the wait clears", async () => {
    await startHarness();
    await setModelReplies([
      bashCallReply(),
      createAssistantMessage({ type: "text", text: "Three issues." }),
    ]);
    const { turnId } = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();

    await clearWait(harness.engineCtx, {
      conversationId: harness.conversationId,
      reason: REASON,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const calls = await modelCalls();
    expect(calls[1]!.messages.at(-1)).toEqual(
      expect.objectContaining({
        role: "user",
        parts: [
          expect.objectContaining({
            text: authorizationCompletedText({
              kind: "plugin",
              provider: PROVIDER,
            }),
          }),
        ],
      }),
    );
  });

  it("puts the link of a person on the web in their web prompt, and keeps it after the link expires", async () => {
    await startHarness();
    await setModelReplies([bashCallReply()]);
    const actor = WEB_ACTOR;
    const { turnId } = await sendFromWeb("List my issues.");

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [`auth:plugin:${PROVIDER}:${actor.userId}`],
    });
    await expect(
      getWebAuthorization(testApp(), {
        actorId: actor.userId,
        conversationId: harness.conversationId,
      }),
    ).resolves.toMatchObject({
      authorizationUrl: expect.stringContaining("junior-eval-oauth"),
    });
    expect(slackApiOutbox.calls("chat.postEphemeral")).toEqual([]);
    await expect(authorizationRequests()).resolves.toEqual([
      expect.objectContaining({
        actorId: actor.userId,
        delivery: "private_link_sent",
        turnId,
      }),
    ]);
    await expect(conversationStatus()).resolves.toBe("needs_input");

    // As main's paused Turn, the wait outlives the link.
    await harness.advanceTime(LINK_TTL_MS / 1000 + 1);
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
    });
    await expect(webPrompt()).resolves.toBeDefined();
    await expect(conversationStatus()).resolves.toBe("needs_input");
    expectNoSlackPosts();
  });

  it("closes the web prompt when the person stops the waiting Turn", async () => {
    await startHarness();
    await setModelReplies([bashCallReply()]);
    const { turnId } = await sendFromWeb("List my issues.");
    await harness.runUntilIdle();

    // A person's stop runs core's stop only on a core deployment.
    const coreApp = patchConfig(testApp(), { turnEngine: "core" });
    await stopThreadTree(
      harness.withAppQueue(coreApp),
      [harness.conversationId],
      {
        stoppedAtMs: Date.now(),
      },
    );
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
    await expect(webPrompt()).resolves.toBeUndefined();
    await expect(conversationStatus()).resolves.toBe("stopped");
    expectNoSlackPosts();
  });

  it("keeps a newer Turn's web prompt when an ended Turn's end arrives again before the newer Turn parks", async () => {
    let redeliverOlderEnd: (() => Promise<void>) | undefined;
    await startHarness(undefined, async () => {
      // Runs after the newer Turn's gate wrote its prompt, before it parks.
      await redeliverOlderEnd?.();
    });
    await setModelReplies([bashCallReply(), bashCallReply("call-2")]);
    const older = await sendFromWeb("List my issues.");
    await harness.runUntilIdle();
    // A wait from before sign-in waits lost their end expires at its wake.
    await harness.engineCtx.executor
      .db()
      .update(juniorTurns)
      .set({ waitUntil: sql`now() - make_interval(mins => 1)` })
      .where(eq(juniorTurns.id, older.turnId));
    await publishWake(harness.engineCtx, harness.conversationId);
    await harness.runUntilIdle();
    await expect(harness.turn(older.turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "wait_expired",
    });

    redeliverOlderEnd = async () => {
      redeliverOlderEnd = undefined;
      await publishTurnEnded(harness.engineCtx, {
        conversationId: harness.conversationId,
        turnId: older.turnId,
      });
      await harness.runUntilIdle();
    };
    const newer = await sendFromWeb("List my issues again.");
    await harness.runUntilIdle();

    expect(redeliverOlderEnd).toBeUndefined();
    await expect(harness.turn(newer.turnId)).resolves.toMatchObject({
      state: "waiting",
    });
    await expect(webPrompt()).resolves.toMatchObject({
      authorizationUrl: expect.stringContaining("junior-eval-oauth"),
    });
    await expect(conversationStatus()).resolves.toBe("needs_input");
  });

  it("keeps the web prompt for the person's newer link when a newer Turn replaces the waiting one", async () => {
    await startHarness();
    await setModelReplies([bashCallReply(), bashCallReply("call-2")]);
    const older = await sendFromWeb("List my issues.");
    await harness.runUntilIdle();
    const olderLink = await linkState(WEB_ACTOR.userId);

    const newer = await sendFromWeb(
      "List my issues again.",
      await harness.addActor(),
    );
    await harness.runUntilIdle();

    await expect(harness.turn(older.turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });
    await expect(harness.turn(newer.turnId)).resolves.toMatchObject({
      state: "waiting",
    });
    await expect(linkState(WEB_ACTOR.userId)).resolves.not.toBe(olderLink);
    await expect(conversationStatus()).resolves.toBe("needs_input");
    expectNoSlackPosts();
  });

  it.each([
    {
      name: "an Automation run on system credentials",
      source: { kind: "scheduled_automation" },
      actor: { platform: "system", name: "automation" },
    },
    {
      name: "a child agent on its requester's credentials",
      source: { kind: "parent_message" },
      actor: ACTOR,
    },
    {
      name: "another Slack app's bot",
      source: "slack bot",
      actor: ACTOR,
    },
  ] as const)(
    "fails the sign-in of $name with main's text, without a link or a wait",
    async ({ source, actor }) => {
      await startHarness();
      await setModelReplies([
        bashCallReply(),
        createAssistantMessage({ type: "text", text: "Blocked." }),
      ]);
      const { turnId } =
        source === "slack bot"
          ? await sendFromSlackBot()
          : await harness.send({
              text: "List the issues.",
              // A child agent takes only its stored parent's messages.
              source:
                source.kind === "parent_message"
                  ? {
                      ...source,
                      parentConversationId: await harness.addParent(),
                    }
                  : source,
              actor,
            });

      await harness.runUntilIdle();

      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "completed",
        waitReasons: null,
      });
      expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toEqual([]);
      expect(slackApiOutbox.calls("chat.postEphemeral")).toEqual([]);
      await expect(authorizationRequests()).resolves.toEqual([]);
      await expect(toolResults()).resolves.toEqual([
        expect.objectContaining({
          isError: false,
          content: [
            { type: "text", text: "401 Unauthorized" },
            {
              type: "text",
              text: `Authorization is required for ${PROVIDER}, but this turn cannot start an authorization flow.`,
            },
          ],
        }),
      ]);
    },
  );
});
