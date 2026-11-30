import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { getWebAuthorization } from "@/chat/conversations/web-authorization";
import { getStateAdapter } from "@/chat/state/adapter";
import { stopTurns } from "@/core/turn/schedule";
import { GET as oauthCallback } from "@/handlers/oauth-callback";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { testWaitUntil } from "../fixtures/oauth-callback-after-harness";
import { createAssistantMessage } from "../fixtures/model-stream";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { resetTestEnv } from "../fixtures/stub-env";
import { ACTOR, type TurnHarness } from "../fixtures/turn-harness";
import {
  bash,
  bashCallReply,
  callbackOptions,
  captureIssueRequests,
  connectedNotices,
  createSignInHarness,
  createSignInHelpers,
  egressBash,
  PROVIDER,
  REASON,
  resetSignInTest,
  resumeNote,
  SIGN_IN_NOTE,
  signInRequest,
} from "../fixtures/turn-sign-in";

// A person finishes a core Turn's sign-in through the real OAuth callback.

let harness: TurnHarness;
const {
  linkState,
  completeSignIn,
  conversationStatus,
  authorizationEvents,
  authorizationRequests,
  toolResults,
} = createSignInHelpers(() => harness);

async function startHarness(
  ...args: Parameters<typeof createSignInHarness>
): Promise<void> {
  harness = await createSignInHarness(...args);
}

describe("the sign-in callback of a core Turn", () => {
  beforeEach(resetSignInTest);
  afterEach(() => resetTestEnv());

  it("continues the same Turn with the token when the person finishes the sign-in", async () => {
    await startHarness(({ credentialContext }) =>
      egressBash(credentialContext),
    );
    const providerRequests = captureIssueRequests();
    await setModelReplies([
      bashCallReply("call-1"),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "One issue: Fix login." }),
    ]);
    const { turnId } = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    await expect(conversationStatus()).resolves.toBe("needs_input");

    const page = await completeSignIn(await linkState());
    await harness.runUntilIdle();

    expect(page.status).toBe(200);
    await expect(page.text()).resolves.toContain(
      "Your request is being processed in Slack.",
    );
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(modelCalls()).resolves.toHaveLength(3);
    expect(providerRequests).toEqual(["Bearer eval-oauth-access-token"]);
    expect(harness.sends()).toEqual([
      expect.objectContaining({ text: "One issue: Fix login." }),
    ]);
    await expect(resumeNote()).resolves.toEqual(SIGN_IN_NOTE);
    expect(connectedNotices()).toEqual([]);
    await expect(
      authorizationEvents("authorization_completed"),
    ).resolves.toEqual([
      expect.objectContaining({
        actorId: ACTOR.userId,
        authorizationId: `${turnId}:plugin:${PROVIDER}`,
      }),
    ]);
    await expect(conversationStatus()).resolves.toBe("done");
  });

  it("continues a web Turn and closes its sign-in prompt", async () => {
    await startHarness(({ credentialContext }) =>
      egressBash(credentialContext),
    );
    captureIssueRequests();
    await setModelReplies([
      bashCallReply("call-1"),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "One issue." }),
    ]);
    const actor = { platform: "web", userId: "web-user-1" } as const;
    const { turnId } = await harness.send({
      text: "List my issues.",
      actor,
      source: {
        kind: "web",
        visibility: "private",
        conversationId: harness.conversationId,
      },
      destination: null,
    });
    await harness.runUntilIdle();

    const page = await completeSignIn(await linkState(actor.userId));
    await harness.runUntilIdle();

    await expect(page.text()).resolves.toContain("Your request is continuing");
    await expect(
      getWebAuthorization({
        actorId: actor.userId,
        conversationId: harness.conversationId,
      }),
    ).resolves.toBeUndefined();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
  });

  it("only connects the account when the Turn of the link has ended", async () => {
    await startHarness();
    await setModelReplies([bashCallReply()]);
    const { turnId } = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    await stopTurns(harness.engineCtx, harness.conversationId);
    await harness.runUntilIdle();

    await completeSignIn(await linkState());
    await harness.runUntilIdle();

    await expect(
      createUserTokenStore().get(ACTOR.userId, PROVIDER),
    ).resolves.toMatchObject({ accessToken: "eval-oauth-access-token" });
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
    await expect(modelCalls()).resolves.toHaveLength(1);
    expect(connectedNotices()).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          text: "Your Eval OAuth account is now connected. You can start using Eval OAuth commands.",
        }),
      }),
    ]);
  });

  it("resumes no Turn when the link's user did not ask in the link's Turn", async () => {
    await startHarness();
    await setModelReplies([bashCallReply(), bashCallReply("call-2")]);
    const mine = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    const state = await linkState();
    const theirs = await harness.send({
      text: "List mine too.",
      actor: { ...ACTOR, userId: "U456" },
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();
    const key = `oauth-state:${state}`;
    const stored = (await getStateAdapter().get(key)) as object;
    await getStateAdapter().set(key, { ...stored, userId: "U456" });

    await completeSignIn(state);
    await harness.runUntilIdle();

    for (const { turnId } of [mine, theirs]) {
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "waiting",
      });
    }
    await expect(modelCalls()).resolves.toHaveLength(2);
  });

  it("queues instead of waiting when the sign-in ends before the step commits", async () => {
    await startHarness(
      ({ credentialContext }) => egressBash(credentialContext),
      async () => {
        await completeSignIn(await linkState());
      },
    );
    captureIssueRequests();
    await setModelReplies([
      bashCallReply("call-1"),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "One issue." }),
    ]);
    const { turnId } = await harness.send({ text: "List my issues." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(resumeNote()).resolves.toEqual(SIGN_IN_NOTE);
  });

  it("keeps each person's sign-in wait when two people need the same sign-in", async () => {
    await startHarness();
    await setModelReplies([
      bashCallReply(),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);
    const first = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    const firstLink = await linkState();

    const other = "U456";
    const otherReason = `auth:plugin:${PROVIDER}:${other}`;
    const second = await harness.send({
      text: "List mine too.",
      actor: { platform: "web", userId: other },
      source: {
        kind: "web",
        visibility: "private",
        conversationId: harness.conversationId,
      },
      destination: null,
    });
    await harness.runUntilIdle();

    await expect(harness.turn(first.turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [REASON],
    });
    await expect(harness.turn(second.turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [otherReason],
    });

    // The first person's sign-in continues only their Turn.
    await completeSignIn(firstLink);
    await harness.runUntilIdle();

    await expect(harness.turn(first.turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(harness.turn(second.turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [otherReason],
    });
    await expect(
      authorizationEvents("authorization_completed"),
    ).resolves.toEqual([
      expect.objectContaining({
        actorId: ACTOR.userId,
        authorizationId: `${first.turnId}:plugin:${PROVIDER}`,
      }),
    ]);
    await expect(
      getWebAuthorization({
        actorId: other,
        conversationId: harness.conversationId,
      }),
    ).resolves.toBeDefined();
    await expect(conversationStatus()).resolves.toBe("needs_input");
  });

  it("continues the person's newer waiting Turn when they use the older Turn's link", async () => {
    await startHarness();
    await setModelReplies([
      bashCallReply(),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);
    const older = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    const olderLink = await linkState();
    const newer = await harness.send({
      text: "List my issues again.",
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();
    await expect(harness.turn(older.turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "superseded",
    });

    await completeSignIn(olderLink);
    await harness.runUntilIdle();

    await expect(harness.turn(newer.turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(harness.sends()).toEqual([
      expect.objectContaining({ text: "Done." }),
    ]);
    expect(connectedNotices()).toEqual([]);
    await expect(
      authorizationEvents("authorization_completed"),
    ).resolves.toEqual([
      expect.objectContaining({
        authorizationId: `${newer.turnId}:plugin:${PROVIDER}`,
      }),
    ]);
  });

  it("also continues the person's waiting Turn when the sign-in ends before the link's step commits", async () => {
    let signInDuringStep = false;
    await startHarness(
      () => bash,
      async () => {
        if (signInDuringStep) {
          signInDuringStep = false;
          await completeSignIn(await linkState());
        }
      },
    );
    await setModelReplies([
      bashCallReply(),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "Done." }),
      createAssistantMessage({ type: "text", text: "Done too." }),
    ]);
    const waiting = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    signInDuringStep = true;

    const inFlight = await harness.send({
      text: "List my issues again.",
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();

    for (const { turnId } of [waiting, inFlight]) {
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "completed",
      });
    }
  });

  it("continues each of the person's Turns that needs the sign-in when they use one link", async () => {
    let signInDuringStep = false;
    let webLink: string | undefined;
    await startHarness(
      () => bash,
      async () => {
        if (signInDuringStep) {
          signInDuringStep = false;
          webLink = await linkState(ACTOR.userId);
          await completeSignIn(await linkState());
        }
      },
    );
    await setModelReplies([
      bashCallReply(),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "Done." }),
      createAssistantMessage({ type: "text", text: "Done too." }),
    ]);
    const slack = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    signInDuringStep = true;

    const web = await harness.send({
      text: "List my issues again.",
      actor: { platform: "web", userId: ACTOR.userId },
      source: {
        kind: "web",
        visibility: "private",
        conversationId: harness.conversationId,
      },
      destination: null,
    });
    await harness.runUntilIdle();

    for (const { turnId } of [slack, web]) {
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "completed",
      });
    }
    // Each wait sends one wake at its end: only the Slack Turn waited.
    expect(harness.queue.pending().filter(({ due }) => !due)).toHaveLength(1);
    await expect(
      authorizationEvents("authorization_completed"),
    ).resolves.toEqual(
      expect.arrayContaining(
        [slack, web].map(({ turnId }) =>
          expect.objectContaining({
            authorizationId: `${turnId}:plugin:${PROVIDER}`,
          }),
        ),
      ),
    );
    await expect(conversationStatus()).resolves.toBe("done");
    await expect(
      getWebAuthorization({
        actorId: ACTOR.userId,
        conversationId: harness.conversationId,
      }),
    ).resolves.toBeUndefined();

    // The web Turn's own link still connects the account and continues
    // nothing.
    const page = await completeSignIn(webLink!);
    await harness.runUntilIdle();
    expect(page.status).toBe(200);
    await expect(modelCalls()).resolves.toHaveLength(4);
  });

  it("sends a new link and closes each sign-in when the same Turn needs it again", async () => {
    await startHarness();
    await setModelReplies([
      bashCallReply("call-1"),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "Done." }),
    ]);
    const { turnId } = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    await completeSignIn(await linkState());
    await harness.runUntilIdle();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
    });
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(2);

    await completeSignIn(await linkState());

    await expect(conversationStatus()).resolves.toBe("working");
    await expect(
      authorizationEvents("authorization_completed"),
    ).resolves.toHaveLength(2);
    await harness.runUntilIdle();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
  });

  it("fails the callback of a core Turn's link with no engine context after it stores the token", async () => {
    await startHarness();
    await setModelReplies([bashCallReply()]);
    await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();

    await expect(
      oauthCallback(
        signInRequest(await linkState()),
        PROVIDER,
        testWaitUntil,
        callbackOptions(),
      ),
    ).rejects.toThrow("needs an engine context");
    await expect(
      createUserTokenStore().get(ACTOR.userId, PROVIDER),
    ).resolves.toMatchObject({ accessToken: "eval-oauth-access-token" });
  });

  it.each([
    {
      name: "an Automation run on system credentials",
      source: { kind: "scheduled_automation" },
      actor: { platform: "system", name: "automation" },
      text: `This run uses system credentials, which have no ${PROVIDER} access. Switch it to creator credentials and connect a ${PROVIDER} account.`,
    },
    {
      name: "a child agent on its requester's credentials",
      source: { kind: "parent_message" },
      actor: ACTOR,
      text: `This run needs a connected ${PROVIDER} account.`,
    },
  ] as const)(
    "blocks $name without a link or a wait",
    async ({ source, actor, text }) => {
      await startHarness();
      await setModelReplies([
        bashCallReply(),
        createAssistantMessage({ type: "text", text: "Blocked." }),
      ]);
      const { turnId } = await harness.send({
        text: "List the issues.",
        source,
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
          isError: true,
          content: [{ type: "text", text }],
        }),
      ]);
    },
  );
});
