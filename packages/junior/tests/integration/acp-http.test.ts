import * as acp from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { createPersonalToken } from "@/personal-tokens/store";
import { createThreadFixture } from "../fixtures/thread";
import {
  ACP_TEST_URL as ACP_URL,
  connectionCookie,
  initializeAndAuthenticate,
  initializeRequest,
  createAcpTestApp,
  withAcpClient,
  withRawAcpConnection,
} from "../fixtures/acp-http";
import { useAppContext } from "../fixtures/app-context";
import { useAcceptingQueue } from "../fixtures/accepting-queue";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

describe("remote ACP HTTP", () => {
  it("mounts the endpoint without extra app config", async () => {
    await createThreadFixture(testApp());
    const { app } = await createAcpTestApp({
      botName: "Marky",
    });

    const response = await app.fetch(initializeRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      result: { protocolVersion: acp.PROTOCOL_VERSION },
    });
  });

  it("stays mounted without dashboard authentication", async () => {
    await createThreadFixture(testApp());
    const { app } = await createAcpTestApp({
      botName: "Marky",
      dashboard: { disabled: true },
    });

    const response = await app.fetch(initializeRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      result: { authMethods: [] },
    });
  });

  it("initializes with isolated cookies and rejects a valid personal token", async () => {
    const harness = await createThreadFixture(testApp());
    const { app, context: appContext } = await createAcpTestApp({
      botName: "Marky",
    });

    const anonymous = await app.fetch(initializeRequest());
    const token = await createPersonalToken(appContext, {
      email: harness.actor.email,
      name: "ACP rejected token",
    });
    const bearerRequest = initializeRequest();
    bearerRequest.headers.set("Authorization", `Bearer ${token.token}`);
    const bearer = await app.fetch(bearerRequest);
    const oldConnectionId = anonymous.headers.get("Acp-Connection-Id");
    if (!oldConnectionId) {
      throw new Error("ACP initialize returned no connection");
    }
    const oldCookie = connectionCookie(anonymous);
    const fresh = await app.fetch(initializeRequest("fresh-connection"));
    const freshConnectionId = fresh.headers.get("Acp-Connection-Id");
    if (!freshConnectionId) {
      throw new Error("ACP initialize returned no fresh connection");
    }
    const freshCookie = connectionCookie(fresh);
    const delayedDelete = await app.request(ACP_URL, {
      method: "DELETE",
      headers: {
        "Acp-Connection-Id": oldConnectionId,
        Cookie: oldCookie,
      },
    });
    const freshStream = await app.request(ACP_URL, {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        "Acp-Connection-Id": freshConnectionId,
        Cookie: freshCookie,
      },
    });

    expect(anonymous.status).toBe(200);
    expect(bearer.status).toBe(401);
    expect(delayedDelete.status).toBe(202);
    expect(delayedDelete.headers.get("set-cookie")).toBeNull();
    expect(freshStream.status).toBe(200);
    await freshStream.body?.cancel();
  });

  it("validates JSON-RPC envelopes, ignores extra envelope fields, and validates initialization", async () => {
    await createThreadFixture(testApp());
    const { app } = await createAcpTestApp({
      botName: "Marky",
    });
    const nullId = await app.fetch(initializeRequest(null));
    const traced = await app.request(ACP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { elicitation: { url: {} } },
        },
        traceId: "4d9cafe51592dab8c12d155ac7426fab",
        spanId: "edccd78db661c28b",
        sampled: true,
      }),
    });
    const malformed = await app.request(ACP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", privatePrompt: "sentinel" }),
    });
    const initializeWithResult = await app.request(ACP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "initialize",
        params: { protocolVersion: acp.PROTOCOL_VERSION },
        result: {},
      }),
    });
    const failedInitialize = await app.request(ACP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { clientCapabilities: {} },
      }),
    });
    const initialized = await app.fetch(initializeRequest());
    const connectionId = initialized.headers.get("Acp-Connection-Id");
    if (!connectionId) throw new Error("ACP initialize returned no connection");
    const cookie = connectionCookie(initialized);
    const resultAndError = await app.request(ACP_URL, {
      method: "POST",
      headers: {
        "Acp-Connection-Id": connectionId,
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        result: {},
        error: { code: -32603, message: "failed" },
      }),
    });
    const invalidConnectionId = await app.request(ACP_URL, {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        "Acp-Connection-Id": "../../invalid",
      },
    });
    const invalidSessionId = await app.request(ACP_URL, {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        "Acp-Connection-Id": connectionId,
        "Acp-Session-Id": "local:acp:invalid",
        Cookie: cookie,
      },
    });

    expect(nullId.status).toBe(200);
    expect(nullId.headers.get("Acp-Connection-Id")).toBeTruthy();
    await expect(nullId.json()).resolves.toMatchObject({
      id: null,
      result: { protocolVersion: acp.PROTOCOL_VERSION },
    });
    expect(traced.status).toBe(200);
    await expect(traced.json()).resolves.toMatchObject({
      id: 2,
      result: { protocolVersion: acp.PROTOCOL_VERSION },
    });
    expect(malformed.status).toBe(400);
    expect(initializeWithResult.status).toBe(400);
    expect(resultAndError.status).toBe(400);
    expect(failedInitialize.status).toBe(200);
    expect(failedInitialize.headers.get("Acp-Connection-Id")).toBeNull();
    await expect(failedInitialize.json()).resolves.toMatchObject({
      error: { code: -32602 },
    });
    expect(invalidConnectionId.status).toBe(400);
    expect(invalidSessionId.status).toBe(400);
  });

  it.each([
    {
      protocolVersion: 2,
      info: { name: "v2-client", version: "1.0.0" },
      capabilities: { elicitation: { url: {} } },
    },
    {
      protocolVersion: 3,
      clientInfo: "unknown shape",
      capabilities: { elicitation: { url: {} }, future: [] },
    },
  ])(
    "answers a client that asks for version $protocolVersion with version 1",
    async (params) => {
      await createThreadFixture(testApp());
      const { app } = await createAcpTestApp();
      const response = await app.request(ACP_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params,
        }),
      });

      expect(response.headers.get("Acp-Connection-Id")).toBeTruthy();
      await expect(response.json()).resolves.toMatchObject({
        result: { protocolVersion: 1, agentInfo: { name: "junior" } },
      });
    },
  );

  it("requires ACP authentication before session methods", async () => {
    const harness = await createThreadFixture(testApp());
    const { app, context: appContext } = await createAcpTestApp({
      botName: "Marky",
    });

    const error = await withAcpClient(appContext, {
      app,
      email: harness.actor.email,
      run: async (context) => {
        const initialized = await context.request(
          acp.methods.agent.initialize,
          {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: { elicitation: { url: {} } },
          },
        );
        expect(initialized.authMethods).toEqual([
          expect.objectContaining({ id: "junior" }),
        ]);
        try {
          await context.request(acp.methods.agent.session.new, {
            cwd: "/client/workspace",
            mcpServers: [],
          });
          return undefined;
        } catch (cause) {
          return cause;
        }
      },
      state: harness.state,
    });

    expect(error).toMatchObject({ code: -32000 });
  });

  it("ignores client MCP servers, accepts only the advertised model, and validates prompts", async () => {
    const { app, context: appContext } = await createAcpTestApp({
      botName: "Marky",
      queue: { apiUrl: queueUrl() },
    });
    const harness = await createThreadFixture(appContext);
    const result = await withAcpClient(appContext, {
      app,
      email: harness.actor.email,
      run: async (context) => {
        await initializeAndAuthenticate(context);
        const mcpServers: acp.McpServer[] = [
          { command: "example", args: [], env: [], name: "example" },
        ];
        const session = await context.request(acp.methods.agent.session.new, {
          cwd: "/client/workspace",
          mcpServers,
        });
        const loaded = await context.request(acp.methods.agent.session.load, {
          sessionId: session.sessionId,
          cwd: "/client/workspace",
          mcpServers,
        });
        const selectModel = (sessionId: string, value: string) =>
          context.request(acp.methods.agent.session.setConfigOption, {
            sessionId,
            configId: "model",
            value,
          });
        const selected = await selectModel(session.sessionId, "junior");
        await expect(
          selectModel(session.sessionId, "other"),
        ).rejects.toMatchObject({
          code: -32602,
        });
        await expect(
          selectModel(`local:acp:${"0".repeat(32)}`, "junior"),
        ).rejects.toMatchObject({
          code: -32002,
        });
        const promptErrors: unknown[] = [];
        for (const prompt of [
          [
            {
              type: "image" as const,
              data: "AA==",
              mimeType: "image/png",
            },
          ],
          [
            {
              type: "image" as const,
              data: Buffer.concat([
                Buffer.from("GIF89a"),
                Buffer.alloc(3 * 1024 * 1024),
              ]).toString("base64"),
              mimeType: "image/gif",
            },
          ],
          [{ type: "text" as const, text: " " }],
          [{ type: "text" as const, text: "x".repeat(32_001) }],
          [
            {
              type: "text" as const,
              text: "Unknown fields are not accepted.",
              privatePrompt: "sentinel",
            },
          ],
        ]) {
          try {
            await context.request(acp.methods.agent.session.prompt, {
              sessionId: session.sessionId,
              prompt,
            });
          } catch (error) {
            promptErrors.push(error);
          }
        }
        return { loaded, promptErrors, selected, session };
      },
      state: harness.state,
    });

    const retriedSessions = await withRawAcpConnection(appContext, {
      app,
      email: harness.actor.email,
      run: async (request) => {
        await request(0, acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { elicitation: { url: {} } },
        });
        await request("auth", acp.methods.agent.authenticate, {
          methodId: "junior",
        });
        const setup = { cwd: "/client/workspace" };
        return [
          await request(1, acp.methods.agent.session.new, {
            ...setup,
            mcpServers: [
              {
                command: "example",
                args: [],
                env: [{ name: "TOKEN", value: "private-sentinel" }],
                name: "example",
              },
            ],
          }),
          await request(1, acp.methods.agent.session.new, {
            ...setup,
            mcpServers: [],
          }),
        ];
      },
      state: harness.state,
    });

    const configOptions = [
      {
        category: "model",
        currentValue: "junior",
        id: "model",
        name: "Model",
        options: [{ name: "Marky", value: "junior" }],
        type: "select",
      },
    ];
    expect(result.session.configOptions).toEqual(configOptions);
    expect(result.loaded).toEqual({ configOptions });
    expect(result.selected).toEqual({ configOptions });
    expect(retriedSessions[1]).toEqual(retriedSessions[0]);
    expect(result.promptErrors).toHaveLength(5);
    expect(result.promptErrors).toEqual([
      expect.objectContaining({ code: -32602 }),
      expect.objectContaining({ code: -32602 }),
      expect.objectContaining({ code: -32602 }),
      expect.objectContaining({ code: -32602 }),
      expect.objectContaining({ code: -32602 }),
    ]);
  });
});
