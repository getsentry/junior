import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { unlinkProvider } from "@/chat/credentials/unlink-provider";
import { createEncryptedState } from "@/chat/encryption/state";
import { getWebAuthorization } from "@/threads/web-authorization";
import { stopTurns } from "@/core/turn/schedule";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import type { GatewayRedirect } from "../fixtures/oauth-gateway";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { resetTestEnv } from "../fixtures/stub-env";
import { ACTOR, type TurnHarness } from "../fixtures/turn-harness";
import {
  bash,
  bashCallReply,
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
  signInState,
} from "../fixtures/turn-sign-in";
import type { AppContext } from "@/app/context";
import { MOVE_EVERY_INPUT } from "../fixtures/turn-engine";
import { patchConfig } from "../fixtures/config";
import { openSignInLink } from "../fixtures/oauth-gateway";
import { settingsSignIns } from "../fixtures/sign-in-requests";
import { linkSlackUser } from "../fixtures/slack-user";
import { signedInViewer } from "../fixtures/user";

let app: AppContext;
const testApp = () => app;

let harness: TurnHarness;
const { openLink, completeSignIn, threadStatus, authorizationEvents } =
  createSignInHelpers(testApp, () => harness);

async function startHarness(
  tool?: Parameters<typeof createSignInHarness>[1],
  afterGate?: Parameters<typeof createSignInHarness>[2],
): Promise<void> {
  harness = await createSignInHarness(testApp(), tool, afterGate);
}

describe("the sign-in callback of a core Turn", () => {
  beforeEach(async () => {
    app = await resetSignInTest();
  });
  afterEach(() => resetTestEnv());

  it("continues the same Turn with the token when the person finishes the sign-in", async () => {
    await startHarness(({ credentialContext }) =>
      egressBash(testApp(), credentialContext),
    );
    const providerRequests = captureIssueRequests();
    await setModelReplies([
      bashCallReply("call-1"),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "One issue: Fix login." }),
    ]);
    const { turnId } = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    await expect(threadStatus()).resolves.toBe("needs_input");

    const page = await completeSignIn(await openLink());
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
    expect(harness.sends().map(({ text }) => text)).toEqual([
      `<@${ACTOR.userId}> I need access to your Eval OAuth account to continue. I sent you a private link.\n\n*Why:* List my issues.`,
      "One issue: Fix login.",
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
    await expect(threadStatus()).resolves.toBe("done");
  });

  it("continues a web Turn and closes its sign-in prompt", async () => {
    app = patchConfig(app, {
      dashboard: { baseURL: "https://junior.example.com" },
    });
    await startHarness(({ credentialContext }) =>
      egressBash(testApp(), credentialContext),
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
        threadId: harness.threadId,
      },
      destination: null,
    });
    await harness.runUntilIdle();

    const page = await completeSignIn(await openLink(actor.userId));
    await harness.runUntilIdle();

    const body = await page.text();
    expect(body).toContain(
      `Your request is continuing in ${testApp().config.bot.name}.`,
    );
    expect(body).toContain(
      `href="https://junior.example.com/conversations/${encodeURIComponent(harness.threadId)}"`,
    );
    await expect(
      getWebAuthorization(testApp(), {
        actorId: actor.userId,
        threadId: harness.threadId,
        kind: "plugin",
        provider: PROVIDER,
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
    await stopTurns(harness.engineCtx, harness.threadId, MOVE_EVERY_INPUT);
    await harness.runUntilIdle();

    await completeSignIn(await openLink());
    await harness.runUntilIdle();

    await expect(
      createUserTokenStore(testApp()).get(ACTOR.userId, PROVIDER),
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
    const opened = await openLink();
    const theirs = await harness.send({
      text: "List mine too.",
      actor: { ...ACTOR, userId: "U456" },
      actorIdentityId: await harness.addActor(),
    });
    await harness.runUntilIdle();
    const key = `oauth-state:${signInState(opened)}`;
    const stored = (await testApp().state.get(key)) as object;
    await testApp().state.set(key, { ...stored, userId: "U456" });

    await completeSignIn(opened);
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
      ({ credentialContext }) => egressBash(testApp(), credentialContext),
      async () => {
        await completeSignIn(await openLink());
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
    const firstLink = await openLink();

    const other = "U456";
    const otherReason = `auth:plugin:${PROVIDER}:${other}`;
    const second = await harness.send({
      text: "List mine too.",
      actor: { platform: "web", userId: other },
      source: {
        kind: "web",
        visibility: "private",
        threadId: harness.threadId,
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
      getWebAuthorization(testApp(), {
        actorId: other,
        threadId: harness.threadId,
        kind: "plugin",
        provider: PROVIDER,
      }),
    ).resolves.toBeDefined();
    await expect(threadStatus()).resolves.toBe("needs_input");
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
    const olderLink = await openLink();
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
    expect(harness.sends().at(-1)).toEqual(
      expect.objectContaining({ text: "Done." }),
    );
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
          await completeSignIn(await openLink());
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
    let webLink: GatewayRedirect | undefined;
    await startHarness(
      () => bash,
      async () => {
        if (signInDuringStep) {
          signInDuringStep = false;
          webLink = await openLink(ACTOR.userId);
          await completeSignIn(await openLink());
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
        threadId: harness.threadId,
      },
      destination: null,
    });
    await harness.runUntilIdle();

    for (const { turnId } of [slack, web]) {
      await expect(harness.turn(turnId)).resolves.toMatchObject({
        state: "completed",
      });
    }
    expect(harness.queue.pending().filter(({ due }) => !due)).toHaveLength(0);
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
    await expect(threadStatus()).resolves.toBe("done");
    await expect(
      getWebAuthorization(testApp(), {
        actorId: ACTOR.userId,
        threadId: harness.threadId,
        kind: "plugin",
        provider: PROVIDER,
      }),
    ).resolves.toBeUndefined();

    const page = await completeSignIn(webLink!);
    await harness.runUntilIdle();
    expect(page.status).toBe(200);
    await expect(modelCalls()).resolves.toHaveLength(4);
  });

  it("sends a new link when the person asks again after another browser came back from the provider", async () => {
    await startHarness();
    await setModelReplies([bashCallReply("call-1"), bashCallReply("call-2")]);
    await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    const opened = await openLink();

    const refused = await completeSignIn({ ...opened, cookie: "" });
    expect(refused.status).toBe(403);
    await harness.send({ text: "Send me a new link." });
    await harness.runUntilIdle();

    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(2);
    expect((await completeSignIn(await openLink())).status).toBe(200);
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
    await completeSignIn(await openLink());
    await harness.runUntilIdle();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
    });
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(2);

    await completeSignIn(await openLink());

    await expect(threadStatus()).resolves.toBe("working");
    await expect(
      authorizationEvents("authorization_completed"),
    ).resolves.toHaveLength(2);
    await harness.runUntilIdle();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
  });
});

describe("the token digest of a waiting sign-in", () => {
  beforeEach(async () => {
    app = await resetSignInTest();
    await startHarness(({ credentialContext }) =>
      egressBash(testApp(), credentialContext),
    );
  });
  afterEach(() => resetTestEnv());

  const signInTokensKey = (turnId: string) =>
    `junior:sign-in-tokens:${turnId}:plugin:${PROVIDER}:${ACTOR.userId}`;

  async function waitWithRevokedTokens() {
    captureIssueRequests("revoked-access-token");
    await createUserTokenStore(testApp()).set(ACTOR.userId, PROVIDER, {
      accessToken: "revoked-access-token",
      expiresAt: Date.now() + 3_600_000,
      refreshToken: "eval-oauth-refresh-token",
      scope: "read",
    });
    await setModelReplies([
      bashCallReply("call-1"),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "One issue: Fix login." }),
    ]);
    const { turnId } = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    await expect(threadStatus()).resolves.toBe("needs_input");
    return turnId;
  }

  it("keeps no readable copy of the account's tokens while the Turn waits", async () => {
    const turnId = await waitWithRevokedTokens();
    const record = await createEncryptedState(testApp(), testApp().state).get(
      signInTokensKey(turnId),
    );

    expect(record).toEqual({ accessTokenSha256: expect.any(String) });
    expect(JSON.stringify(record)).not.toContain("revoked-access-token");
  });

  it("drops the digest when the person finishes the sign-in", async () => {
    const turnId = await waitWithRevokedTokens();

    await completeSignIn(await openLink());
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(
      testApp().state.get(signInTokensKey(turnId)),
    ).resolves.toBeNull();
  });

  it("forgets the digest when the person disconnects the account", async () => {
    const turnId = await waitWithRevokedTokens();
    const tokens = createUserTokenStore(testApp());

    await unlinkProvider(testApp(), ACTOR.userId, PROVIDER, tokens);

    await expect(tokens.get(ACTOR.userId, PROVIDER)).resolves.toBeUndefined();
    await expect(
      testApp().state.get(signInTokensKey(turnId)),
    ).resolves.toBeNull();
  });
});

describe("connecting a waiting sign-in from Settings", () => {
  const EMAIL = "person@example.com";

  beforeEach(async () => {
    app = await resetSignInTest();
    await startHarness(({ credentialContext }) =>
      egressBash(testApp(), credentialContext),
    );
    await linkSlackUser(testApp(), EMAIL, ACTOR.userId);
  });
  afterEach(() => resetTestEnv());

  async function waitForSignIn() {
    await setModelReplies([
      bashCallReply("call-1"),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "One issue: Fix login." }),
    ]);
    const { turnId } = await harness.send({ text: "List my issues." });
    await harness.runUntilIdle();
    return {
      threadId: harness.threadId,
      turnId,
      kind: "plugin",
      provider: PROVIDER,
    } as const;
  }

  async function waitWithRevokedTokens() {
    const providerRequests = captureIssueRequests("revoked-access-token");
    await createUserTokenStore(testApp()).set(ACTOR.userId, PROVIDER, {
      accessToken: "revoked-access-token",
      expiresAt: Date.now() + 3_600_000,
      refreshToken: "eval-oauth-refresh-token",
      scope: "read",
    });
    const key = await waitForSignIn();
    return { key, providerRequests };
  }

  const signInTokensKey = ({ turnId }: { turnId: string }) =>
    `junior:sign-in-tokens:${turnId}:plugin:${PROVIDER}:${ACTOR.userId}`;

  const settings = async () =>
    await settingsSignIns(harness.withAppQueue(testApp()), EMAIL);

  it("continues a Slack Turn when the person connects from Settings", async () => {
    const providerRequests = captureIssueRequests();
    const key = await waitForSignIn();
    const signIns = await settings();

    const response = await signIns.connect(key);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      status: "redirect",
      authorizationUrl: expect.stringMatching(
        /^https:\/\/junior\.example\.com\/_junior\/connect\//,
      ),
    });
    const opened = await openSignInLink(testApp(), body.authorizationUrl);
    expect(new URL(opened.providerUrl).searchParams.get("scope")).toBe("read");
    await completeSignIn(opened);
    await harness.runUntilIdle();

    await expect(harness.turn(key.turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(providerRequests).toEqual(["Bearer eval-oauth-access-token"]);
    await expect(signIns.list()).resolves.toEqual([]);
  });

  it("continues the Turn with no new link when the account is already connected", async () => {
    captureIssueRequests();
    const key = await waitForSignIn();
    await createUserTokenStore(testApp()).set(ACTOR.userId, PROVIDER, {
      accessToken: "eval-oauth-access-token",
      expiresAt: Date.now() + 3_600_000,
      refreshToken: "eval-oauth-refresh-token",
      scope: "read",
    });

    const response = await (await settings()).connect(key);
    await harness.runUntilIdle();

    expect(await response.json()).toEqual({ status: "resumed" });
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(1);
    await expect(harness.turn(key.turnId)).resolves.toMatchObject({
      state: "completed",
    });
  });

  it("continues the Turn with no new link when the person signed in again elsewhere", async () => {
    const { key } = await waitWithRevokedTokens();
    await createUserTokenStore(testApp()).set(ACTOR.userId, PROVIDER, {
      accessToken: "eval-oauth-access-token",
      expiresAt: Date.now() + 3_600_000,
      refreshToken: "eval-oauth-refresh-token",
      scope: "read",
    });

    const response = await (await settings()).connect(key);
    await harness.runUntilIdle();

    expect(await response.json()).toEqual({ status: "resumed" });
    await expect(harness.turn(key.turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(testApp().state.get(signInTokensKey(key))).resolves.toBeNull();
  });

  it("starts a new sign-in when the provider rejects the account's tokens", async () => {
    const { key, providerRequests } = await waitWithRevokedTokens();

    const response = await (await settings()).connect(key);
    const body = await response.json();
    expect(body).toEqual({
      status: "redirect",
      authorizationUrl: expect.any(String),
    });
    await completeSignIn(
      await openSignInLink(testApp(), body.authorizationUrl),
    );
    await harness.runUntilIdle();

    await expect(harness.turn(key.turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(providerRequests).toEqual([
      "Bearer revoked-access-token",
      "Bearer eval-oauth-access-token",
    ]);
    await expect(testApp().state.get(signInTokensKey(key))).resolves.toBeNull();
  });

  it("starts a new sign-in when the account's new tokens lack the scope the wait needs", async () => {
    const { key } = await waitWithRevokedTokens();
    await createUserTokenStore(testApp()).set(ACTOR.userId, PROVIDER, {
      accessToken: "eval-oauth-access-token",
      expiresAt: Date.now() + 3_600_000,
      refreshToken: "eval-oauth-refresh-token",
      scope: "write",
    });

    const response = await (await settings()).connect(key);

    expect(await response.json()).toEqual({
      status: "redirect",
      authorizationUrl: expect.any(String),
    });
    await expect(harness.turn(key.turnId)).resolves.toMatchObject({
      state: "waiting",
    });
  });

  it("starts no sign-in when the Turn's newest request is from someone other than the wait's owner", async () => {
    captureIssueRequests();
    const key = await waitForSignIn();
    await testApp()
      .sql.db()
      .update(juniorTurnInbox)
      .set({
        payload: sql`jsonb_set(${juniorTurnInbox.payload}, '{actor,userId}', '"U456"')`,
      })
      .where(eq(juniorTurnInbox.turnId, key.turnId));
    const links = slackApiOutbox.authorizationLinks(ACTOR.userId).length;

    const response = await (await settings()).connect(key);

    expect(response.status).toBe(404);
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(links);
    await expect(harness.turn(key.turnId)).resolves.toMatchObject({
      state: "waiting",
    });
  });

  it("gives a sign-in wait with no deadline one when Settings sends a new link", async () => {
    captureIssueRequests();
    const key = await waitForSignIn();
    await testApp()
      .sql.db()
      .update(juniorTurns)
      .set({ waitUntil: sql`'infinity'::timestamptz` })
      .where(eq(juniorTurns.id, key.turnId));

    const response = await (await settings()).connect(key);

    expect(await response.json()).toMatchObject({ status: "redirect" });
    const { waitUntil } = await harness.turn(key.turnId);
    expect(Number.isFinite(waitUntil?.getTime())).toBe(true);
  });

  it("closes a web Turn's sign-in prompt when it continues with no new link", async () => {
    app = patchConfig(app, {
      dashboard: { baseURL: "https://junior.example.com" },
    });
    await startHarness(({ credentialContext }) =>
      egressBash(testApp(), credentialContext),
    );
    captureIssueRequests();
    await setModelReplies([
      bashCallReply("call-1"),
      bashCallReply("call-2"),
      createAssistantMessage({ type: "text", text: "One issue." }),
    ]);
    const viewer = await signedInViewer(testApp(), EMAIL);
    const actor = { platform: "web", userId: viewer.id } as const;
    const { turnId } = await harness.send({
      text: "List my issues.",
      actor,
      source: {
        kind: "web",
        visibility: "private",
        threadId: harness.threadId,
      },
      destination: null,
    });
    await harness.runUntilIdle();
    const prompt = {
      actorId: actor.userId,
      threadId: harness.threadId,
      kind: "plugin",
      provider: PROVIDER,
    } as const;
    await expect(getWebAuthorization(testApp(), prompt)).resolves.toBeDefined();
    await createUserTokenStore(testApp()).set(actor.userId, PROVIDER, {
      accessToken: "eval-oauth-access-token",
      expiresAt: Date.now() + 3_600_000,
      refreshToken: "eval-oauth-refresh-token",
      scope: "read",
    });

    const response = await (
      await settings()
    ).connect({
      threadId: harness.threadId,
      turnId,
      kind: "plugin",
      provider: PROVIDER,
    });
    await harness.runUntilIdle();

    expect(await response.json()).toEqual({ status: "resumed" });
    await expect(
      getWebAuthorization(testApp(), prompt),
    ).resolves.toBeUndefined();
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
  });
});
