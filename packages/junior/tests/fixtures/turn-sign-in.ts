import { expect, onTestFinished } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import type { AppContext } from "@/app/context";
import { getWebAuthorization } from "@/threads/web-authorization";
import type { CredentialContext } from "@/chat/credentials/context";
import { authorizationCompletedText } from "@/chat/pi/thread-events";
import { HOST_MANAGED_CREDENTIAL_PLACEHOLDER } from "@/chat/plugins/auth/auth-token-placeholder";
import { formatSandboxCommandResult } from "@/chat/sandbox/command-result";
import { executeSandboxEgressRequest } from "@/chat/sandbox/egress/proxy";
import {
  createSandboxEgressCredentialToken,
  readSandboxEgressSignals,
} from "@/chat/sandbox/egress/session";
import { deliverSlackSignIn } from "@/chat/slack/oauth-private-delivery";
import type { ToolDefinition } from "@/core/tool";
import { juniorThreads } from "@/db/schema";
import { GET as oauthCallback } from "@/handlers/oauth-callback";
import { createAuthGate } from "@/turn-steps/auth-gate";
import { findTurnRequester, type TurnRequester } from "@/turn-steps/requester";
import { mswServer } from "../msw/server";
import { EVAL_OAUTH_CODE } from "../msw/handlers/eval-oauth";
import { resetSlackApiMockState } from "../msw/handlers/slack-api";
import { modelCalls } from "./ai-emulator";
import { createAssistantMessage } from "./model-stream";
import {
  testWaitUntil,
  waitUntilCallbacks,
} from "./oauth-callback-after-harness";
import { createEvalProviderAccountApp } from "./eval-provider-account";
import { openSignInLink, type GatewayRedirect } from "./oauth-gateway";
import { slackApiOutbox } from "./slack-api-outbox";
import { resetTestEnv } from "./stub-env";
import { ACTOR, createTurnHarness, type TurnHarness } from "./turn-harness";

export const PROVIDER = "eval-oauth";
export const REASON = `auth:plugin:${PROVIDER}:${ACTOR.userId}`;
export const LINK_TTL_MS = 10 * 60_000;

export const bash: ToolDefinition = {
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

export function egressBash(
  app: AppContext,
  credentials: CredentialContext,
): ToolDefinition {
  return {
    ...bash,
    async execute() {
      const egressId = `egress-${randomUUID()}`;
      const startedAtMs = Date.now();
      const response = await executeSandboxEgressRequest(app, {
        request: new Request(ISSUES_URL, {
          headers: {
            authorization: `Bearer ${HOST_MANAGED_CREDENTIAL_PLACEHOLDER}`,
          },
        }),
        egressId,
        upstreamUrl: new URL(ISSUES_URL),
        credentialToken: createSandboxEgressCredentialToken(app, {
          credentials,
          egressId,
        }),
      });
      const { authRequired } = await readSandboxEgressSignals(app, egressId, {
        startedAtMs,
        endedAtMs: Date.now(),
      });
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

export function bashCallReply(id = "call-1") {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "bash", arguments: {}, id }],
  });
}

export async function resetSignInTest(): Promise<AppContext> {
  resetSlackApiMockState();
  resetTestEnv({
    EVAL_OAUTH_CLIENT_ID: "eval-oauth-client",
    EVAL_OAUTH_CLIENT_SECRET: "eval-oauth-secret",
    JUNIOR_BASE_URL: "https://junior.example.com",
    JUNIOR_SECRET: "test-secret",
  });
  return await createEvalProviderAccountApp({ id: "eval-account-1" });
}

export async function createSignInHarness(
  app: AppContext,
  tool: (requester: TurnRequester) => ToolDefinition = () => bash,
  afterGate?: () => Promise<unknown>,
): Promise<TurnHarness> {
  const harness = await createTurnHarness(app, {
    tools: async (turn) => {
      const deps = {
        executor: app.sql,
        app,
        deliverSlackSignIn,
      };
      const requester = await findTurnRequester(deps, turn);
      const gated = createAuthGate(deps, turn, requester, {
        pendingSignIn: () => undefined,
      })(tool(requester), "sandbox");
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
        onSilentEnd: () => Promise.resolve([]),
        beforeRequest: () => Promise.resolve(),
        afterReply: () => Promise.resolve([]),
        close: () => {},
      };
    },
  });
  onTestFinished(() => harness.close());
  return harness;
}

export function signInState({ providerUrl }: GatewayRedirect): string {
  return new URL(providerUrl).searchParams.get("state")!;
}

function signInRequest(opened: GatewayRedirect): Request {
  return new Request(
    `https://junior.example.com/api/oauth/callback/${PROVIDER}?state=${signInState(opened)}&code=${EVAL_OAUTH_CODE}`,
    { headers: { cookie: opened.cookie } },
  );
}

export const callbackOptions = (
  app: Pick<AppContext, "catalog" | "config">,
) => ({
  botName: app.config.bot.name,
  callback: "gateway" as const,
  catalog: app.catalog,
});

export function captureIssueRequests(revokedToken?: string): string[] {
  const headers: string[] = [];
  mswServer.use(
    http.get(ISSUES_URL, ({ request }) => {
      const authorization = request.headers.get("authorization") ?? "";
      headers.push(authorization);
      return authorization === `Bearer ${revokedToken}`
        ? new HttpResponse(null, { status: 401 })
        : HttpResponse.json([{ title: "Fix login" }]);
    }),
  );
  return headers;
}

export function connectedNotices() {
  return slackApiOutbox
    .calls("chat.postMessage")
    .filter(({ params }) => String(params["text"]).includes("now connected"));
}

export async function resumeNote() {
  const calls = await modelCalls();
  return calls[1]?.messages.at(-1);
}

export const SIGN_IN_NOTE = expect.objectContaining({
  role: "user",
  parts: [
    expect.objectContaining({
      text: authorizationCompletedText({ kind: "plugin", provider: PROVIDER }),
    }),
  ],
});

export const WEB_ACTOR = { platform: "web", userId: "web-user-1" } as const;

export function expectNoSlackPosts() {
  expect(slackApiOutbox.calls("chat.postMessage")).toEqual([]);
  expect(slackApiOutbox.calls("chat.postEphemeral")).toEqual([]);
}

export function createSignInHelpers(
  app: () => AppContext,
  current: () => TurnHarness,
) {
  async function openLink(webActorId?: string): Promise<GatewayRedirect> {
    const url = webActorId
      ? (
          await getWebAuthorization(app(), {
            actorId: webActorId,
            threadId: current().threadId,
            kind: "plugin",
            provider: PROVIDER,
          })
        )?.authorizationUrl
      : slackApiOutbox.authorizationLinks(ACTOR.userId).at(-1);
    return await openSignInLink(app(), url!);
  }
  async function completeSignIn(opened: GatewayRedirect) {
    const response = await oauthCallback(
      app(),
      signInRequest(opened),
      PROVIDER,
      testWaitUntil,
      { ...callbackOptions(app()), engineCtx: current().engineCtx },
    );
    for (const callback of waitUntilCallbacks.splice(0)) {
      await callback();
    }
    return response;
  }
  async function threadStatus() {
    const [row] = await app()
      .sql.db()
      .select({ status: juniorThreads.status })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, current().threadId));
    return row?.status;
  }
  async function authorizationEvents(
    type: "authorization_requested" | "authorization_completed",
  ) {
    const events = await app().stores.events.loadEventsOfType(
      current().threadId,
      type,
    );
    return events.map(({ data }) => data);
  }

  function authorizationRequests() {
    return authorizationEvents("authorization_requested");
  }
  function toolResults() {
    return current()
      .history()
      .then((messages) =>
        messages.filter((message) => message.role === "toolResult"),
      );
  }
  function sendFromWeb(text: string, actorIdentityId?: string) {
    return current().send({
      text,
      actor: WEB_ACTOR,
      source: {
        kind: "web",
        visibility: "private",
        threadId: current().threadId,
      },
      destination: null,
      ...(actorIdentityId ? { actorIdentityId } : undefined),
    });
  }

  function webPrompt() {
    return getWebAuthorization(app(), {
      actorId: WEB_ACTOR.userId,
      threadId: current().threadId,
      kind: "plugin",
      provider: PROVIDER,
    });
  }

  return {
    openLink,
    completeSignIn,
    threadStatus,
    authorizationEvents,
    authorizationRequests,
    toolResults,
    sendFromWeb,
    webPrompt,
  };
}
