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
import { slackApiOutbox } from "./slack-api-outbox";
import { resetTestEnv } from "./stub-env";
import { ACTOR, createTurnHarness, type TurnHarness } from "./turn-harness";

// A sandbox call of a core Turn that finds missing credentials, through the
// host's sign-in gate and main's OAuth link delivery. Only Slack and the
// model are fakes.

export const PROVIDER = "eval-oauth";
export const REASON = `auth:plugin:${PROVIDER}:${ACTOR.userId}`;
export const LINK_TTL_MS = 10 * 60_000;

// A `bash` that gives what the sandbox's `bash` gives when egress finds no
// credential, with no egress behind it.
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

/**
 * A `bash` that stands in only for the sandbox VM. The command's request
 * goes through main's egress proxy with the Turn's credentials, and the
 * result reads the egress signal and takes the sandbox's form, as
 * `executeBash` in `chat/sandbox/sandbox.ts` does.
 */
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
        // The sandbox gives a CLI the placeholder token, as its env does.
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

/**
 * Resets Slack and env, and sets up the provider's OAuth app. Returns that
 * app, which the test runs on.
 */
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

/** A core Turn harness whose one tool is `tool` behind the sign-in gate. */
export async function createSignInHarness(
  app: AppContext,
  tool: (requester: TurnRequester) => ToolDefinition = () => bash,
  // Runs after the gated tool, before its step commits.
  afterGate?: () => Promise<unknown>,
): Promise<TurnHarness> {
  const harness = await createTurnHarness(app, {
    tools: async (turn) => {
      const deps = { executor: app.sql, app };
      const requester = await findTurnRequester(deps, turn);
      const gated = createAuthGate(
        deps,
        turn,
        requester,
      )(tool(requester), "sandbox");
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
        waitBeforeRequest: () => Promise.resolve(undefined),
        afterReply: () => Promise.resolve([]),
        close: () => {},
      };
    },
  });
  onTestFinished(() => harness.close());
  return harness;
}

export function signInRequest(state: string): Request {
  return new Request(
    `https://junior.example.com/api/oauth/callback/${PROVIDER}?state=${state}&code=${EVAL_OAUTH_CODE}`,
  );
}

export const callbackOptions = (
  app: Pick<AppContext, "catalog" | "config">,
) => ({
  botName: app.config.bot.name,
  catalog: app.catalog,
});

/** The `Authorization` headers of the provider requests that egress sent. */
export function captureIssueRequests(): string[] {
  const headers: string[] = [];
  mswServer.use(
    http.get(ISSUES_URL, ({ request }) => {
      headers.push(request.headers.get("authorization") ?? "");
      return HttpResponse.json([{ title: "Fix login" }]);
    }),
  );
  return headers;
}

export function connectedNotices() {
  return slackApiOutbox
    .calls("chat.postMessage")
    .filter(({ params }) => String(params["text"]).includes("now connected"));
}

/** The last message of the model call after the sign-in: main's note. */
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

/** The helpers that read the current test's harness. */
export function createSignInHelpers(
  app: () => AppContext,
  current: () => TurnHarness,
) {
  /** The `state` of the newest sign-in link, in Slack or in a web prompt. */
  async function linkState(webActorId?: string): Promise<string> {
    const url = webActorId
      ? (
          await getWebAuthorization(app(), {
            actorId: webActorId,
            conversationId: current().conversationId,
          })
        )?.authorizationUrl
      : slackApiOutbox.authorizationLinks(ACTOR.userId).at(-1);
    return new URL(url!).searchParams.get("state")!;
  }
  /** The person finishes the sign-in: the provider calls the callback. */
  async function completeSignIn(state: string) {
    const response = await oauthCallback(
      app(),
      signInRequest(state),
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
      .where(eq(juniorThreads.conversationId, current().conversationId));
    return row?.status;
  }
  async function authorizationEvents(
    type: "authorization_requested" | "authorization_completed",
  ) {
    const events = await app().stores.events.loadEventsOfType(
      current().conversationId,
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
  /** A message from `WEB_ACTOR` on the dashboard. */
  function sendFromWeb(text: string, actorIdentityId?: string) {
    return current().send({
      text,
      actor: WEB_ACTOR,
      source: {
        kind: "web",
        visibility: "private",
        conversationId: current().conversationId,
      },
      destination: null,
      ...(actorIdentityId ? { actorIdentityId } : undefined),
    });
  }

  function webPrompt() {
    return getWebAuthorization(app(), {
      actorId: WEB_ACTOR.userId,
      conversationId: current().conversationId,
    });
  }

  return {
    linkState,
    completeSignIn,
    conversationStatus: threadStatus,
    authorizationEvents,
    authorizationRequests,
    toolResults,
    sendFromWeb,
    webPrompt,
  };
}
