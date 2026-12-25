import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { createEngineContext } from "@/turn-steps/engine-context";
import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, gte } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { defineJuniorPlugins } from "@/app";
import { runChat, type ChatIo } from "@/cli/chat";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { receiveLocalOAuthCredential } from "@/chat/local/credential-sync";
import { juniorTurns } from "@/db/schema";
import { GET as mcpOAuthCallback } from "@/handlers/mcp-oauth-callback";
import { GET as pluginOAuthCallback } from "@/handlers/oauth-callback";
import { signInWaitReason } from "@/turn-steps/auth-gate";
import { installGateway } from "../fixtures/ai-gateway";
import { createTestAppContext } from "../fixtures/app-context";
import { evalOAuthPlugin } from "../fixtures/eval-oauth-plugin";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_AUTHORIZATION_ENDPOINT,
  EVAL_MCP_SERVER_URL,
} from "../msw/handlers/eval-mcp-auth";
import { mswServer } from "../msw/server";

const BASE_URL = "https://junior.example.test";
const DONE = "Eval Auth is connected.";

const budgetPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: {
      transport: "http",
      url: EVAL_MCP_SERVER_URL,
      allowedTools: ["budget-echo"],
    },
  },
});

const call = (name: string, args: Record<string, unknown> = {}) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

const searchBudget = call("searchTools", {
  source: `mcp:${EVAL_MCP_AUTH_PROVIDER}`,
  intent: "look up the budget",
});

const EVAL_OAUTH_AUTHORIZATION_ENDPOINT =
  "https://example.com/junior-eval-oauth/oauth/authorize";
const DEV_SERVER_PORT = "4999";

type SignIn = {
  kind: "mcp" | "plugin";
  provider: string;
  authorizationEndpoint: string;
};

const MCP_SIGN_IN: SignIn = {
  kind: "mcp",
  provider: EVAL_MCP_AUTH_PROVIDER,
  authorizationEndpoint: EVAL_MCP_AUTHORIZATION_ENDPOINT,
};

const PLUGIN_SIGN_IN: SignIn = {
  kind: "plugin",
  provider: "eval-oauth",
  authorizationEndpoint: EVAL_OAUTH_AUTHORIZATION_ENDPOINT,
};

async function waitForSignInWait(
  devServer: AppContext,
  signIn: SignIn,
  since: Date,
): Promise<void> {
  const reason = signInWaitReason(signIn.kind, signIn.provider, "local-cli");
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const waiting = await devServer.sql
      .db()
      .select({ waitReasons: juniorTurns.waitReasons })
      .from(juniorTurns)
      .where(
        and(
          eq(juniorTurns.state, "waiting"),
          gte(juniorTurns.createdAt, since),
        ),
      );
    if (waiting.some(({ waitReasons }) => waitReasons?.includes(reason))) {
      return;
    }
    await sleep(50);
  }
  throw new Error(`The Turn never waited for the ${signIn.provider} sign-in`);
}

async function devServerCallback(
  devServer: AppContext,
  signIn: SignIn,
  request: Request,
): Promise<Response> {
  const noBackgroundWork = () => {
    throw new Error("The relay starts no background work");
  };
  const options = {
    botName: devServer.config.bot.name,
    callback: "gateway" as const,
    engineCtx: createEngineContext(devServer),
  };
  return signIn.kind === "mcp"
    ? await mcpOAuthCallback(devServer, request, signIn.provider, options)
    : await pluginOAuthCallback(
        devServer,
        request,
        signIn.provider,
        noBackgroundWork,
        { ...options, catalog: devServer.catalog },
      );
}

async function approveInBrowser(
  devServer: AppContext,
  signIn: SignIn,
  link: string,
  since: Date,
): Promise<void> {
  await waitForSignInWait(devServer, signIn, since);
  const approval = await fetch(link, { redirect: "manual" });
  const callback = approval.headers.get("location");
  if (!callback) {
    throw new Error(`The authorization link returned ${approval.status}`);
  }
  const relayed = await devServerCallback(
    devServer,
    signIn,
    new Request(callback),
  );
  const local = relayed.headers.get("location");
  if (relayed.status !== 302 || !local) {
    throw new Error(`The dev server callback returned ${relayed.status}`);
  }
  const completed = await fetch(local);
  if (!completed.ok) {
    throw new Error(`The CLI callback returned ${completed.status}`);
  }
}

async function runSignInPrompt(args: {
  devServer: AppContext;
  signIn: SignIn;
  plugin: Parameters<typeof defineJuniorPlugins>[0][number];
}) {
  const errors: string[] = [];
  const output: string[] = [];
  const approvals: Promise<void>[] = [];
  const since = new Date();
  const io: ChatIo = {
    error: (line) => {
      errors.push(line);
      const link = line
        .split("\n")
        .find((part) => part.startsWith(args.signIn.authorizationEndpoint));
      if (link) {
        approvals.push(
          approveInBrowser(args.devServer, args.signIn, link, since),
        );
      }
    },
    input: process.stdin,
    output: process.stdout,
    write: (text) => {
      output.push(text);
    },
  };
  const exitCode = await runChat(["-p", "look", "up", "my", "work"], io, {
    pluginSet: defineJuniorPlugins([args.plugin]),
  });
  await Promise.all(approvals);
  return { approvals, errors, exitCode, output };
}

describe("junior chat -p sign-in", { timeout: 60_000 }, () => {
  it("prints the MCP sign-in link and resumes the waiting Turn after the browser callback", async () => {
    vi.stubEnv("JUNIOR_BASE_URL", BASE_URL);
    const model = await installGateway();
    model.reply(searchBudget, searchBudget, DONE);

    const { approvals, errors, exitCode, output } = await runSignInPrompt({
      devServer: createTestAppContext(),
      signIn: MCP_SIGN_IN,
      plugin: budgetPlugin,
    });

    expect(errors).toEqual([
      expect.stringMatching(
        /^Connect your Eval Auth account:\nhttps:\/\/eval-auth\.example\.test\/oauth\/authorize\?.+\nOnce you've authorized, I'll continue automatically\.$/,
      ),
      `tool: searchTools ok {"mcp_auth_required":{"provider":"eval-auth"}}`,
      expect.stringMatching(/^tool: searchTools ok .*budget-echo/),
    ]);
    expect(approvals).toHaveLength(1);
    expect(output).toEqual([`${DONE}\n`]);
    expect(exitCode).toBe(0);
    expect(model.agentRequests()).toBe(3);
    expect(JSON.stringify(model.agentPrompts()[2]!.messages.at(-1))).toContain(
      "budget-echo",
    );
  });

  it("syncs the plugin credential to the dev server and resumes the waiting Turn", async () => {
    vi.stubEnv("JUNIOR_BASE_URL", BASE_URL);
    vi.stubEnv("PORT", DEV_SERVER_PORT);
    vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
    vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
    const devServer = createTestAppContext({
      options: { development: { enabled: true, port: DEV_SERVER_PORT } },
    });
    const issueTokens: (string | null)[] = [];
    mswServer.use(
      http.post(
        `http://127.0.0.1:${DEV_SERVER_PORT}/api/internal/local-oauth-credentials`,
        async ({ request }) =>
          await receiveLocalOAuthCredential(devServer, request),
      ),
      http.get("https://example.com/api/issues", ({ request }) => {
        issueTokens.push(request.headers.get("authorization"));
        return HttpResponse.json([]);
      }),
    );
    const model = await installGateway();
    model.reply(call("evalOauth_issues"), call("evalOauth_issues"), DONE);

    const { approvals, errors, exitCode, output } = await runSignInPrompt({
      devServer,
      signIn: PLUGIN_SIGN_IN,
      plugin: evalOAuthPlugin,
    });

    expect(errors).toEqual([
      expect.stringMatching(
        /^Connect your Eval OAuth account:\nhttps:\/\/example\.com\/junior-eval-oauth\/oauth\/authorize\?.+\nOnce you've authorized, I'll continue automatically\.$/,
      ),
      expect.stringMatching(/^tool: evalOauth_issues /),
      expect.stringMatching(/^tool: evalOauth_issues ok/),
    ]);
    expect(approvals).toHaveLength(1);
    expect(output).toEqual([`${DONE}\n`]);
    expect(exitCode).toBe(0);
    expect(issueTokens).toEqual(["Bearer eval-oauth-access-token"]);
    await expect(
      createUserTokenStore(devServer).get("local-cli", "eval-oauth"),
    ).resolves.toMatchObject({
      accessToken: "eval-oauth-access-token",
      refreshToken: "eval-oauth-refresh-token",
    });
  });
});
