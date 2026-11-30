import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { getAppContext } from "@/app/context";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { stopConversationTree } from "@/chat/conversations/session-stop";
import { getWebAuthorization } from "@/chat/conversations/web-authorization";
import type { CredentialContext } from "@/chat/credentials/context";
import { getConversationEventStore, getSqlExecutor } from "@/chat/db";
import { authorizationCompletedText } from "@/chat/pi/conversation-events";
import { HOST_MANAGED_CREDENTIAL_PLACEHOLDER } from "@/chat/plugins/auth/auth-token-placeholder";
import { formatSandboxCommandResult } from "@/chat/sandbox/command-result";
import { executeSandboxEgressRequest } from "@/chat/sandbox/egress/proxy";
import {
  consumeSandboxEgressAuthRequiredSignal,
  createSandboxEgressCredentialToken,
} from "@/chat/sandbox/egress/session";
import { getStateAdapter } from "@/chat/state/adapter";
import type { ToolDefinition } from "@/core/tool";
import { stopTurns } from "@/core/turn/schedule";
import { clearWait } from "@/core/turn/wait";
import { juniorConversations } from "@/db/schema";
import { GET as oauthCallback } from "@/handlers/oauth-callback";
import { withAuthGate } from "@/turn-steps/auth-gate";
import { findTurnRequester, type TurnRequester } from "@/turn-steps/requester";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import {
  testWaitUntil,
  waitUntilCallbacks,
} from "../fixtures/oauth-callback-after-harness";
import { patchConfig } from "../fixtures/config";
import { createEvalOAuthAccountApp } from "../fixtures/eval-oauth-account";
import { createAssistantMessage } from "../fixtures/model-stream";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { resetTestEnv } from "../fixtures/stub-env";
import {
  ACTOR,
  createTurnHarness,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { EVAL_OAUTH_CODE } from "../msw/handlers/eval-oauth";
import { resetSlackApiMockState } from "../msw/handlers/slack-api";
import { mswServer } from "../msw/server";

// A sandbox call of a core Turn that finds missing credentials, through the
// host's sign-in gate and main's OAuth link delivery. Only Slack and the
// model are fakes.

const PROVIDER = "eval-oauth";
const REASON = `auth:plugin:${PROVIDER}:${ACTOR.userId}`;
const LINK_TTL_MS = 10 * 60_000;

// A `bash` that gives what the sandbox's `bash` gives when egress finds no
// credential, with no egress behind it.
const bash: ToolDefinition = {
  name: "bash",
  description: "Runs a command.",
  parameters: { type: "object", properties: {} },
  replay: "never",
  execute: () =>
    Promise.resolve({
      content: [{ type: "text", text: "401 Unauthorized" }],
      details: {
        exit_code: 30,
        auth_required: {
          provider: PROVIDER,
          grant: { name: "default", access: "read" },
          authorization: { type: "oauth", provider: PROVIDER },
          createdAtMs: Date.now(),
        },
      },
    }),
};

const ISSUES_URL = "https://example.com/api/issues";

/**
 * A `bash` that stands in only for the sandbox VM. The command's request
 * goes through main's egress proxy with the Turn's credentials, and the
 * result reads the egress signal and takes the sandbox's form, as
 * `executeBash` in `chat/sandbox/sandbox.ts` does.
 */
function egressBash(credentials: CredentialContext): ToolDefinition {
  return {
    ...bash,
    async execute() {
      const egressId = `egress-${randomUUID()}`;
      const response = await executeSandboxEgressRequest({
        // The sandbox gives a CLI the placeholder token, as its env does.
        request: new Request(ISSUES_URL, {
          headers: {
            authorization: `Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}`,
          },
        }),
        egressId,
        upstreamUrl: new URL(ISSUES_URL),
        credentialToken: createSandboxEgressCredentialToken({
          credentials,
          egressId,
        }),
      });
      const authRequired =
        await consumeSandboxEgressAuthRequiredSignal(egressId);
      const result = formatSandboxCommandResult({
        ok: response.ok,
        command: `curl -sS --fail-with-body ${ISSUES_URL}`,
        cwd: "/vercel/sandbox",
        exit_code: response.ok ? 0 : 22,
        signal: null,
        timed_out: false,
        stdout: await response.text(),
        stderr: "",
        stdout_truncated: false,
        stderr_truncated: false,
        ...(authRequired ? { auth_required: authRequired } : undefined),
      });
      return {
        content: result.content,
        details: JSON.parse(JSON.stringify(result.details)),
      };
    },
  };
}

function bashCallReply(id = "call-1") {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "bash", arguments: {}, id }],
  });
}

let harness: TurnHarness;

async function startHarness(
  tool: (requester: TurnRequester) => ToolDefinition = () => bash,
  // Runs after the gated tool, before its step commits.
  afterGate?: () => Promise<unknown>,
) {
  harness = await createTurnHarness({
    tools: async (turn) => {
      const deps = { executor: getSqlExecutor(), app: getAppContext() };
      const requester = await findTurnRequester(deps, turn);
      const gated = withAuthGate(deps, turn, requester, tool(requester));
      return {
        definitions: [
          {
            ...gated,
            async execute(args, context) {
              const result = await gated.execute(args, context);
              await afterGate?.();
              return result;
            },
          },
        ],
        close: () => {},
      };
    },
  });
  onTestFinished(() => harness.close());
}

/** The `state` of the newest sign-in link, in Slack or in a web prompt. */
async function linkState(webActorId?: string): Promise<string> {
  const url = webActorId
    ? (
        await getWebAuthorization({
          actorId: webActorId,
          conversationId: harness.conversationId,
        })
      )?.authorizationUrl
    : slackApiOutbox.authorizationLinks(ACTOR.userId).at(-1);
  return new URL(url!).searchParams.get("state")!;
}

function signInRequest(state: string): Request {
  return new Request(
    `https://junior.example.com/api/oauth/callback/${PROVIDER}?state=${state}&code=${EVAL_OAUTH_CODE}`,
  );
}

const callbackOptions = () => ({
  botName: getAppContext().config.bot.userName,
  catalog: getAppContext().catalog,
});

/** The person finishes the sign-in: the provider redirects to the callback. */
async function completeSignIn(state: string) {
  const response = await oauthCallback(
    signInRequest(state),
    PROVIDER,
    testWaitUntil,
    { ...callbackOptions(), engineCtx: harness.engineCtx },
  );
  for (const callback of waitUntilCallbacks.splice(0)) {
    await callback();
  }
  return response;
}

/** The `Authorization` headers of the provider requests that egress sent. */
function captureIssueRequests(): string[] {
  const headers: string[] = [];
  mswServer.use(
    http.get(ISSUES_URL, ({ request }) => {
      headers.push(request.headers.get("authorization") ?? "");
      return HttpResponse.json([{ title: "Fix login" }]);
    }),
  );
  return headers;
}

async function conversationStatus() {
  const [row] = await getSqlExecutor()
    .db()
    .select({ status: juniorConversations.status })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, harness.conversationId));
  return row?.status;
}

function connectedNotices() {
  return slackApiOutbox
    .calls("chat.postMessage")
    .filter(({ params }) => String(params["text"]).includes("now connected"));
}

async function authorizationEvents(
  type: "authorization_requested" | "authorization_completed",
) {
  const events = await getConversationEventStore().loadEventsOfType(
    harness.conversationId,
    type,
  );
  return events.map(({ data }) => data);
}

function authorizationRequests() {
  return authorizationEvents("authorization_requested");
}

/** The last message of the model call after the sign-in: main's note. */
async function resumeNote() {
  const calls = await modelCalls();
  return calls[1]?.messages.at(-1);
}

const SIGN_IN_NOTE = expect.objectContaining({
  role: "user",
  parts: [
    expect.objectContaining({
      text: authorizationCompletedText({ kind: "plugin", provider: PROVIDER }),
    }),
  ],
});

function toolResults() {
  return harness
    .history()
    .then((messages) =>
      messages.filter((message) => message.role === "toolResult"),
    );
}

const WEB_ACTOR = { platform: "web", userId: "web-user-1" } as const;

/** A message from `WEB_ACTOR` on the dashboard. */
function sendFromWeb(text: string, actorIdentityId?: string) {
  return harness.send({
    text,
    actor: WEB_ACTOR,
    source: {
      kind: "web",
      visibility: "private",
      conversationId: harness.conversationId,
    },
    destination: null,
    ...(actorIdentityId ? { actorIdentityId } : undefined),
  });
}

function webPrompt() {
  return getWebAuthorization({
    actorId: WEB_ACTOR.userId,
    conversationId: harness.conversationId,
  });
}

function expectNoSlackPosts() {
  expect(slackApiOutbox.calls("chat.postMessage")).toEqual([]);
  expect(slackApiOutbox.calls("chat.postEphemeral")).toEqual([]);
}

describe("the sign-in gate of a core Turn", () => {
  beforeEach(async () => {
    resetSlackApiMockState();
    resetTestEnv({
      EVAL_OAUTH_CLIENT_ID: "eval-oauth-client",
      EVAL_OAUTH_CLIENT_SECRET: "eval-oauth-secret",
      JUNIOR_BASE_URL: "https://junior.example.com",
      JUNIOR_SECRET: "test-secret",
    });
    await createEvalOAuthAccountApp({ id: "eval-account-1" });
  });

  afterEach(() => resetTestEnv());

  it("sends the person a private link, records the request, and waits until the link expires", async () => {
    await startHarness(({ credentialContext }) =>
      egressBash(credentialContext),
    );
    await setModelReplies([bashCallReply()]);
    const before = Date.now();
    const { turnId } = await harness.send({ text: "List my issues." });

    await harness.runUntilIdle();

    const turn = await harness.turn(turnId);
    expect(turn).toMatchObject({ state: "waiting", waitReasons: [REASON] });
    // The wait lasts as long as the link, on the database clock.
    const waitMs = turn.waitUntil!.getTime() - turn.updatedAt.getTime();
    expect(waitMs).toBeGreaterThan(LINK_TTL_MS - 1_000);
    expect(waitMs).toBeLessThanOrEqual(LINK_TTL_MS);
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(1);
    expect(slackApiOutbox.calls("chat.postMessage")).toEqual([]);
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
          {
            type: "text",
            text: "Eval OAuth needs the person to sign in. The runtime sent them a private sign-in link. The Turn waits until they sign in.",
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
    const first = await harness.turn(turnId);

    // A follow-up of the same person joins the waiting Turn and runs it.
    await harness.send({ text: "Any news?" });
    await harness.runUntilIdle();

    await expect(modelCalls()).resolves.toHaveLength(2);
    const second = await harness.turn(turnId);
    expect(second).toMatchObject({ state: "waiting", waitReasons: [REASON] });
    // The same link expiry, put on the database clock again at this park.
    expect(
      Math.abs(second.waitUntil!.getTime() - first.waitUntil!.getTime()),
    ).toBeLessThan(1_000);
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(1);
    await expect(authorizationRequests()).resolves.toHaveLength(1);
    expect((await toolResults()).at(-1)).toMatchObject({
      content: [
        {
          text: "Eval OAuth needs the person to sign in. The private sign-in link that they already have still works. The Turn waits until they sign in.",
        },
      ],
    });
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

  it("puts the link of a person on the web in their web prompt until the wait expires", async () => {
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
      getWebAuthorization({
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

    await harness.advanceTime(LINK_TTL_MS / 1000 + 1);
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
      endReason: "wait_expired",
    });
    await expect(webPrompt()).resolves.toBeUndefined();
    await expect(conversationStatus()).resolves.toBe("idle");
    expectNoSlackPosts();
  });

  it("closes the web prompt when the person stops the waiting Turn", async () => {
    await startHarness();
    await setModelReplies([bashCallReply()]);
    const { turnId } = await sendFromWeb("List my issues.");
    await harness.runUntilIdle();

    // A person's stop runs core's stop only on a core deployment.
    patchConfig({ turnEngine: "core" });
    await harness.withAppQueue(() =>
      stopConversationTree([harness.conversationId], {
        stoppedAtMs: Date.now(),
      }),
    );
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "cancelled",
    });
    await expect(webPrompt()).resolves.toBeUndefined();
    await expect(conversationStatus()).resolves.toBe("stopped");
    expectNoSlackPosts();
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
