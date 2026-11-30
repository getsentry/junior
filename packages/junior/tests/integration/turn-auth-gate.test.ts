import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { randomUUID } from "node:crypto";
import { getAppContext } from "@/app/context";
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
import type { ToolDefinition } from "@/core/tool";
import { clearWait } from "@/core/turn/wait";
import { withAuthGate } from "@/turn-steps/auth-gate";
import { findTurnRequester, type TurnRequester } from "@/turn-steps/requester";
import { modelCalls, setModelReplies } from "../fixtures/ai-emulator";
import { createEvalOAuthAccountApp } from "../fixtures/eval-oauth-account";
import { createAssistantMessage } from "../fixtures/model-stream";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { resetTestEnv } from "../fixtures/stub-env";
import {
  ACTOR,
  createTurnHarness,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { resetSlackApiMockState } from "../msw/handlers/slack-api";

// A sandbox call of a core Turn that finds missing credentials, through the
// host's sign-in gate and main's OAuth link delivery. Only Slack and the
// model are fakes.

const PROVIDER = "eval-oauth";
const REASON = `auth:plugin:${PROVIDER}`;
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
        ok: false,
        command: `curl -sS --fail-with-body ${ISSUES_URL}`,
        cwd: "/vercel/sandbox",
        exit_code: 22,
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
) {
  harness = await createTurnHarness({
    tools: async (turn) => {
      const deps = { executor: getSqlExecutor(), app: getAppContext() };
      const requester = await findTurnRequester(deps, turn);
      return {
        definitions: [withAuthGate(deps, turn, requester, tool(requester))],
        close: () => {},
      };
    },
  });
  onTestFinished(() => harness.close());
}

async function authorizationRequests() {
  const events = await getConversationEventStore().loadEventsOfType(
    harness.conversationId,
    "authorization_requested",
  );
  return events.map(({ data }) => data);
}

function toolResults() {
  return harness
    .history()
    .then((messages) =>
      messages.filter((message) => message.role === "toolResult"),
    );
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

  it("puts the link of a person on the web in their web prompt", async () => {
    await startHarness();
    await setModelReplies([bashCallReply()]);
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

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [REASON],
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
