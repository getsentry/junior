import {
  defineJuniorPlugin,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import type { Hono } from "hono";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";
import { defineJuniorPlugins, type JuniorAppOptions } from "@/app";
import type { AppContext } from "@/app/context-types";
import {
  finishMcpServiceAccountSignIn,
  startMcpServiceAccountSignIn,
} from "@/chat/mcp/service-account";
import {
  resolveViewerUser,
  updateViewerDisplayName,
} from "@/chat/plugins/viewer";
import { startConnection } from "@/connections/accounts";
import { handleGatewayRequest } from "@/mcp-gateway/route";
import { webActorFromUser } from "@/threads/web-input";
import { linearPlugin } from "../../../junior-linear/src/index.js";
import { patchConfig } from "../fixtures/config";
import {
  callMcpTool,
  connectMcpClient,
  createMcpTestApp,
  createPkce,
  MCP_TEST_ALLOWED_DOMAINS,
  MCP_TEST_ORIGIN,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_REDIRECT_URI,
  MCP_TEST_VIEWER,
  mcpAuthorizeUrl,
  mcpTestUrl,
  withMcpClient,
} from "../fixtures/mcp-http";
import { serveMcpServer } from "../fixtures/mcp-http-server";
import { openSignInLink } from "../fixtures/oauth-gateway";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../fixtures/service-account-mcp";
import { resetTestEnv } from "../fixtures/stub-env";
import { MCP_CLIENT_ID } from "../msw/handlers/mcp-client-metadata";
import { mswServer } from "../msw/server";

const AGENTS = { "Claude Code": MCP_CLIENT_ID };
const BROKEN_URL = "https://broken-mcp.example.test/mcp";

const docsPlugin = defineJuniorPlugin({
  manifest: {
    name: "docs-mcp",
    displayName: "Docs",
    description: "Docs",
    mcp: { transport: "http", url: SERVICE_ACCOUNT_MCP_URL },
    accounts: { serviceAccount: { tools: ["search"] } },
  },
});

const brokenPlugin = defineJuniorPlugin({
  manifest: {
    name: "broken",
    displayName: "Broken",
    description: "Broken",
    mcp: { transport: "http", url: BROKEN_URL },
  },
});

async function createGatewayApp(
  plugins: PluginRegistration[],
  options: JuniorAppOptions = {},
) {
  return await createMcpTestApp({
    allowedDomains: MCP_TEST_ALLOWED_DOMAINS,
    mcpGateway: { agents: AGENTS },
    plugins: defineJuniorPlugins(plugins),
    ...options,
  });
}

const signIn = async (app: Hono, email = MCP_TEST_VIEWER) =>
  await connectMcpClient(app, email, "", "gateway");

const toolNames = async (app: Hono, token: string) =>
  await withMcpClient(
    app,
    token,
    async (client) => (await client.listTools()).tools.map(({ name }) => name),
    "gateway",
  );

async function call(
  app: Hono,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
) {
  const result = await callMcpTool(app, token, name, args, "gateway");
  const [part] = result.content as { text: string }[];
  return { isError: result.isError === true, text: part?.text ?? "" };
}

describe("MCP gateway", () => {
  beforeEach(() => {
    resetTestEnv({ JUNIOR_BASE_URL: MCP_TEST_ORIGIN });
  });

  it("signs in an agent on the list, with a token that only the gateway takes", async () => {
    const { app } = await createGatewayApp([]);

    const refused = await app.request(mcpTestUrl("gateway"), {
      method: "POST",
    });
    const metadataUrl = refused.headers
      .get("www-authenticate")
      ?.match(/resource_metadata="([^"]+)"/)?.[1];
    const metadata = await app.request(metadataUrl ?? "");
    const token = await signIn(app);
    const mcpResponse = await app.request(mcpTestUrl("mcp"), {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(refused.status).toBe(401);
    expect(await metadata.json()).toMatchObject({
      authorization_servers: [`${MCP_TEST_ORIGIN}/api/mcp-gateway/oauth`],
      resource: mcpTestUrl("gateway"),
      scopes_supported: ["tools"],
    });
    expect(await toolNames(app, token)).toEqual([]);
    expect(mcpResponse.status).toBe(401);
  });

  it("refuses an agent that is not on the list, at sign-in and on its next call", async () => {
    const listed = await createGatewayApp([]);
    const token = await signIn(listed.app);
    const requestWith = (app: AppContext) =>
      handleGatewayRequest(
        app,
        new Request(mcpTestUrl("gateway"), {
          method: "DELETE",
          headers: { authorization: `Bearer ${token}` },
        }),
      );
    const mcpGateway = { agents: {} };
    const { app } = await createGatewayApp([], { mcpGateway });

    const authorize = await app.request(
      mcpAuthorizeUrl(
        {
          client_id: MCP_CLIENT_ID,
          code_challenge: createPkce().challenge,
          redirect_uri: MCP_TEST_REDIRECT_URI,
          resource: mcpTestUrl("gateway"),
        },
        "/api/mcp-gateway/oauth/authorize",
      ),
    );
    const onList = await requestWith(listed.context);
    const offList = await requestWith(
      patchConfig(listed.context, { mcpGateway }),
    );

    expect(authorize.status).toBe(400);
    expect(await authorize.text()).toContain(MCP_CLIENT_ID);
    expect(onList.status).toBe(405);
    expect(offList.status).toBe(401);
  });

  it("uses the service account where it may, and the person's own account once they connect it", async () => {
    useServiceAccountMcpServer();
    const { app, context } = await createGatewayApp([docsPlugin]);
    const token = await signIn(app);
    const unconnected = await toolNames(app, token);
    const plugin = context.catalog.getDefinition("docs-mcp")!;
    const serviceAccount = await startMcpServiceAccountSignIn(context, {
      plugin,
      redirectUrl: `${MCP_TEST_ORIGIN}/api/service-accounts/docs-mcp/callback`,
    });
    await finishMcpServiceAccountSignIn(context, {
      callback: new URLSearchParams({
        code: SERVICE_ACCOUNT_MCP_CODE,
        state: serviceAccount.authorizationUrl.searchParams.get("state")!,
      }),
      plugin,
    });

    const names = await toolNames(app, token);
    const shared = await call(app, token, "docs_mcp_search");
    const refused = await call(app, token, "docs_mcp_create");
    const viewer = await resolveViewerUser(context, MCP_TEST_VIEWER);
    const started = await startConnection(
      context,
      "docs-mcp",
      webActorFromUser(viewer!),
    );
    if (!started.ok) throw new Error(started.error);
    const { cookie, providerUrl } = await openSignInLink(
      context,
      started.authorizationUrl,
    );
    const state = new URL(providerUrl).searchParams.get("state");
    await app.request(
      `${MCP_TEST_ORIGIN}/api/oauth/callback/mcp/docs-mcp?code=${SERVICE_ACCOUNT_MCP_CODE}&state=${state}`,
      { headers: { cookie } },
    );
    const own = await call(app, token, "docs_mcp_create");
    const other = await call(
      app,
      await signIn(app, MCP_TEST_OTHER_VIEWER),
      "docs_mcp_create",
    );

    expect(unconnected).toEqual(["connect_account"]);
    expect(names).toEqual([
      "docs_mcp_create",
      "docs_mcp_lookup",
      "docs_mcp_purge",
      "docs_mcp_search",
    ]);
    expect(shared).toEqual({ isError: false, text: "access-1" });
    expect(refused).toEqual({
      isError: true,
      text: `No Docs account is connected. Ask the person to connect it at ${MCP_TEST_ORIGIN}/settings#identities, then try again.`,
    });
    expect(own).toEqual({ isError: false, text: "access-2" });
    expect(other.isError).toBe(true);
  });

  it("serves a plugin's skill, and names the person and their agent on a write", async () => {
    const saved: Record<string, unknown>[] = [];
    serveMcpServer("https://mcp.linear.app/mcp", [
      {
        name: "save_issue",
        inputSchema: { title: z.string(), description: z.string() },
        call: (args) => {
          saved.push(args);
          return { content: [{ type: "text", text: "WEB-10" }] };
        },
      },
    ]);
    const { app, context } = await createGatewayApp([linearPlugin()]);
    const viewer = await resolveViewerUser(context, MCP_TEST_VIEWER);
    await updateViewerDisplayName(context, viewer!.id, "Alice Example");
    const token = await signIn(app);
    const loadSkill = async (file?: string) =>
      await call(app, token, "load_skill", {
        name: "linear",
        ...(file ? { file } : undefined),
      });

    const names = await toolNames(app, token);
    const skill = await loadSkill();
    const linked = await loadSkill("references/issue-writing.md");
    const outside = await loadSkill("../../package.json");
    const write = await call(app, token, "linear_save_issue", {
      title: "Slow modal",
      description: "It takes two seconds.",
    });

    expect(names).toEqual(["load_skill", "linear_save_issue"]);
    expect(skill.text).toContain("# Linear Operations");
    expect(linked.text).toMatch(/^# /);
    expect(outside.isError).toBe(true);
    expect(write).toEqual({ isError: false, text: "WEB-10" });
    expect(saved).toEqual([
      {
        title: "Slow modal",
        description:
          "It takes two seconds.\n\n---\n\nAction taken by Claude Code via **Alice Example**",
      },
    ]);
  });

  it("keeps the other tools when a provider fails, and says that a failed call may have run", async () => {
    mswServer.use(
      http.all(BROKEN_URL, () => new HttpResponse(null, { status: 503 })),
    );
    serveMcpServer("https://mcp.linear.app/mcp", [{ name: "list_issues" }]);
    const { app } = await createGatewayApp([brokenPlugin, linearPlugin()]);
    const token = await signIn(app);

    const names = await toolNames(app, token);
    const failed = await call(app, token, "broken_deploy");

    expect(names).toEqual(["load_skill", "linear_list_issues"]);
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("its result is unknown");
  });
});
