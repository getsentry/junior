import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import type { AppContext } from "@/app/context";
import type { StateAdapter } from "chat";
import type { Hono } from "hono";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createAcpBridge, type AcpBridge } from "@/cli/acp-bridge/bridge";
import {
  acpUrlPaths,
  createFileAcpConnectionStore,
  type AcpConnectionStore,
} from "@/cli/acp-bridge/connection-store";
import {
  connectToAcpDaemon,
  nodeReadableStream,
  runAcpDaemon,
} from "@/cli/acp-bridge/daemon";
import {
  savedEndpoint,
  setupAgent,
  signInAndSave,
} from "@/cli/acp-bridge/setup";
import { refreshConnection } from "@/cli/acp-bridge/refresh";
import { desktopNotification } from "@/cli/acp-bridge/loopback";
import { createThreadFixture } from "../fixtures/thread";
import {
  ACP_TEST_URL,
  authorizeFromElicitation,
  createAcpTestApp,
} from "../fixtures/acp-http";
import { deferred } from "../fixtures/thread-work";
import { useAppContext } from "../fixtures/app-context";
import { useAcceptingQueue } from "../fixtures/accepting-queue";

const queueUrl = useAcceptingQueue();
const testApp = useAppContext(() => ({
  options: { queue: { apiUrl: queueUrl() } },
}));

type StreamKind = "connection" | "session";

type CuttableFetch = {
  cut: (kind: StreamKind) => number;
  opened: (kind: StreamKind) => number;
  fetch: typeof globalThis.fetch;
};

function cuttableFetch(
  app: Hono,
  onPost?: (message: acp.AnyMessage, status: number) => void,
): CuttableFetch {
  const open = new Set<{ cut: () => void; session: boolean }>();
  const openedCount = { connection: 0, session: 0 };
  const streamsOf = (kind: StreamKind) =>
    [...open].filter((entry) => entry.session === (kind === "session"));
  return {
    opened: (kind) => openedCount[kind],
    cut: (kind) => {
      const targets = streamsOf(kind);
      for (const entry of targets) entry.cut();
      return targets.length;
    },
    fetch: async (input, init) => {
      const response = await app.fetch(new Request(input, init));
      if (init?.method === "POST")
        onPost?.(JSON.parse(String(init.body)), response.status);
      if (init?.method !== "GET" || !response.body) return response;
      const reader = response.body.getReader();
      let output!: ReadableStreamDefaultController<Uint8Array>;
      const entry = {
        cut: () => {
          open.delete(entry);
          void reader.cancel().catch(() => undefined);
          try {
            output.close();
          } catch {}
        },
        session: new Headers(init.headers).has("Acp-Session-Id"),
      };
      open.add(entry);
      openedCount[entry.session ? "session" : "connection"] += 1;
      init.signal?.addEventListener("abort", entry.cut, { once: true });
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          output = controller;
        },
        pull: async (controller) => {
          const next = await reader.read().catch(() => ({
            done: true as const,
            value: undefined,
          }));
          try {
            if (next.done) {
              open.delete(entry);
              controller.close();
            } else {
              controller.enqueue(next.value);
            }
          } catch {}
        },
        cancel: async () => {
          open.delete(entry);
          await reader.cancel().catch(() => undefined);
        },
      });
      return new Response(body, {
        headers: response.headers,
        status: response.status,
      });
    },
  };
}

function startBridge(args: {
  appContext: AppContext;
  email: string;
  fetch: typeof globalThis.fetch;
  state: StateAdapter;
  store: AcpConnectionStore;
}): {
  bridge: AcpBridge;
  logs: string[];
  signIns: { message?: string | undefined; url: string }[];
} {
  const logs: string[] = [];
  const signIns: { message?: string | undefined; url: string }[] = [];
  const bridge = createAcpBridge({
    fetch: args.fetch,
    log: (line) => logs.push(line),
    signIn: async (request) => {
      signIns.push(request);
      await authorizeFromElicitation(args.appContext, {
        email: args.email,
        params: {
          elicitationId: "bridge-sign-in",
          message: request.message ?? "",
          mode: "url",
          requestId: "bridge-sign-in",
          url: request.url,
        },
        state: args.state,
      });
    },
    store: args.store,
    streamRetry: { delayMs: 10, maxWaitMs: 2_000 },
    url: ACP_TEST_URL,
  });
  onTestFinished(() => bridge.close());
  return { bridge, logs, signIns };
}

type AttachedClient = {
  attached: Promise<void>;
  end: () => void;
  input: WritableStream<Uint8Array>;
  output: ReadableStream<Uint8Array>;
};

function attachClient(bridge: AcpBridge): AttachedClient {
  let inputController!: ReadableStreamDefaultController<Uint8Array>;
  const bridgeInput = new ReadableStream<Uint8Array>({
    start: (controller) => {
      inputController = controller;
    },
  });
  const fromBridge = new TransformStream<Uint8Array, Uint8Array>();
  return {
    attached: bridge.attach(acp.ndJsonStream(fromBridge.writable, bridgeInput)),
    end: () => {
      try {
        inputController.close();
      } catch {}
    },
    input: new WritableStream<Uint8Array>({
      write: (chunk) => inputController.enqueue(chunk),
    }),
    output: fromBridge.readable,
  };
}

async function withBridgeClient<T>(
  bridge: AcpBridge,
  run: (context: acp.ClientContext) => Promise<T>,
  handlers: {
    onElicitation?: (
      params: acp.CreateElicitationRequest,
    ) => Promise<acp.CreateElicitationResponse>;
  } = {},
): Promise<T> {
  const attached = attachClient(bridge);
  const stream = acp.ndJsonStream(attached.input, attached.output);
  try {
    let client = acp.client({ name: "stdio-test-client" });
    if (handlers.onElicitation) {
      const onElicitation = handlers.onElicitation;
      client = client.onRequest(
        acp.methods.client.elicitation.create,
        async (context) => await onElicitation(context.params),
      );
    }
    return await client.connectWith(stream, run);
  } finally {
    attached.end();
    await attached.attached;
  }
}

async function initializeWithoutElicitation(
  context: acp.ClientContext,
): Promise<acp.InitializeResponse> {
  return await context.request(acp.methods.agent.initialize, {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: {},
  });
}

async function newSession(context: acp.ClientContext): Promise<string> {
  const session = await context.request(acp.methods.agent.session.new, {
    cwd: "/client/workspace",
    mcpServers: [],
  });
  return session.sessionId;
}

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jacp-"));
  onTestFinished(() => fs.rm(dir, { force: true, recursive: true }));
  return dir;
}

async function tempConnectionStore(): Promise<AcpConnectionStore> {
  return createFileAcpConnectionStore(
    path.join(await tempDir(), "connection.json"),
  );
}

async function createBridgeTarget() {
  const fixture = await createThreadFixture(testApp());
  const { app, context: appContext } = await createAcpTestApp({
    queue: { apiUrl: queueUrl() },
  });
  await appContext.state.connect();
  return { app, appContext, fixture };
}

function queuePrompt(
  context: acp.ClientContext,
  sessionId: string,
  text: string,
) {
  return context
    .request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text }],
    })
    .catch((error: unknown) => error);
}

async function loadSession(
  context: acp.ClientContext,
  sessionId: string,
): Promise<acp.LoadSessionResponse> {
  return await context.request(acp.methods.agent.session.load, {
    sessionId,
    cwd: "/client/workspace",
    mcpServers: [],
  });
}

describe("ACP stdio bridge", () => {
  it.each<{ capabilities: acp.ClientCapabilities; offered: boolean }>([
    { capabilities: {}, offered: false },
    { capabilities: { terminal: true }, offered: false },
    { capabilities: { _meta: { "terminal-auth": true } }, offered: true },
    {
      capabilities: {
        auth: { terminal: false },
        _meta: { "terminal-auth": true },
      },
      offered: false,
    },
  ])(
    "negotiates terminal setup with $capabilities",
    async ({ capabilities, offered }) => {
      await acp
        .client({ name: "setup-test" })
        .connectWith(setupAgent(), async (context) => {
          const result = await context.request(acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: capabilities,
          });
          expect(result.authMethods).toMatchObject(
            offered ? [{ type: "terminal" }] : [],
          );
        });
    },
  );

  it("offers terminal setup on first use and saves the URL only after sign-in", async () => {
    const configDir = await tempDir();
    const url = "https://junior.test/api/acp";
    await acp
      .client({ name: "registry" })
      .connectWith(setupAgent(), async (context) => {
        const result = await context.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { auth: { terminal: true } },
        });
        expect(result.authMethods).toMatchObject([
          { type: "terminal", id: "junior", args: ["acp", "setup"] },
        ]);
        await expect(newSession(context)).rejects.toMatchObject({
          code: acp.RequestError.authRequired().code,
        });
      });
    const { app, appContext, fixture } = await createBridgeTarget();
    const { bridge } = startBridge({
      appContext,
      email: fixture.actor.email,
      fetch: cuttableFetch(app).fetch,
      state: appContext.state,
      store: await tempConnectionStore(),
    });
    const desktop = attachClient(bridge);
    const writer = desktop.input.getWriter();
    await writer.write(
      new TextEncoder().encode(JSON.stringify(desktopNotification) + "\n"),
    );
    writer.releaseLock();
    const attached = attachClient(bridge);
    try {
      await signInAndSave({
        stream: acp.ndJsonStream(attached.input, attached.output),
        configDir,
        url,
        signIn: async (request) => {
          expect(await savedEndpoint(configDir)).toBeUndefined();
          await authorizeFromElicitation(appContext, {
            email: fixture.actor.email,
            params: {
              mode: "url",
              url: request.url,
              message: request.message ?? "",
              elicitationId: "setup",
              requestId: "setup",
            },
            state: appContext.state,
          });
        },
      });
    } finally {
      attached.end();
      desktop.end();
      await Promise.all([attached.attached, desktop.attached]);
    }
    expect(await savedEndpoint(configDir)).toBe(url);
    expect((await fs.stat(path.join(configDir, "acp-url"))).mode & 0o777).toBe(
      0o600,
    );
    await withBridgeClient(bridge, async (context) => {
      await initializeWithoutElicitation(context);
      await newSession(context);
    });
  });

  it("replaces a daemon that runs other code, frames newline-delimited JSON-RPC over the daemon socket, and stops when idle", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const dir = await tempDir();
    const paths = acpUrlPaths(dir, ACP_TEST_URL);
    const socketPath = paths.socket;
    const { bridge, signIns } = startBridge({
      appContext,
      email: fixture.actor.email,
      fetch: cuttableFetch(app).fetch,
      state: appContext.state,
      store: createFileAcpConnectionStore(paths.connection),
    });
    const old = spawn(
      process.execPath,
      [
        "-e",
        "require('node:net').createServer().listen(process.argv[1], () => console.log('ready'))",
        socketPath,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    onTestFinished(() => void old.kill("SIGKILL"));
    await once(old.stdout, "data");
    await fs.writeFile(
      `${socketPath}.json`,
      JSON.stringify({ pid: old.pid, version: "old" }),
    );
    const oldExit = once(old, "exit");
    let daemon: Promise<void> | undefined;
    const socket = await connectToAcpDaemon({
      log: () => undefined,
      socketPath,
      startDaemon: () => {
        daemon = runAcpDaemon({
          bridge,
          idleMs: 1_000,
          log: () => undefined,
          socketPath,
          version: "new",
        });
      },
      version: "new",
    });
    await expect(oldExit).resolves.toEqual([null, "SIGTERM"]);
    await expect(
      fs.readFile(`${socketPath}.json`, "utf8").then(JSON.parse),
    ).resolves.toEqual({ pid: process.pid, version: "new" });
    const reader = nodeReadableStream(socket).getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    const nextLine = async (): Promise<unknown> => {
      while (!buffered.includes("\n")) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Daemon output ended");
        buffered += decoder.decode(chunk.value, { stream: true });
      }
      const newline = buffered.indexOf("\n");
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      const message: unknown = JSON.parse(line);
      return message;
    };
    const initialize = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} },
    });

    socket.write(initialize.slice(0, 20));
    socket.write(`${initialize.slice(20)}\n`);
    await expect(nextLine()).resolves.toMatchObject({
      id: 1,
      result: {
        protocolVersion: acp.PROTOCOL_VERSION,
        authMethods: [expect.objectContaining({ id: "junior" })],
      },
    });
    socket.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: "custom", method: "_junior/unknown", params: {} })}\n`,
    );
    await expect(nextLine()).resolves.toMatchObject({
      id: "custom",
      error: { code: -32601 },
    });
    expect(signIns).toHaveLength(1);

    socket.end();
    await daemon;
    await expect(fs.access(socketPath)).rejects.toThrow("ENOENT");
  });

  it("starts one daemon when several start at once over a stale socket file", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const dir = await tempDir();
    const paths = acpUrlPaths(dir, ACP_TEST_URL);
    await fs.writeFile(paths.socket, "");
    const logs: string[] = [];
    const daemons = Array.from({ length: 4 }, () =>
      runAcpDaemon({
        bridge: startBridge({
          appContext,
          email: fixture.actor.email,
          fetch: cuttableFetch(app).fetch,
          state: appContext.state,
          store: createFileAcpConnectionStore(paths.connection),
        }).bridge,
        idleMs: 500,
        log: (line) => logs.push(line),
        socketPath: paths.socket,
        version: "test",
      }),
    );
    await Promise.all(daemons);

    expect(logs.filter((line) => line.includes("listening"))).toHaveLength(1);
    expect(
      logs.filter((line) => line.includes("Another ACP daemon")),
    ).toHaveLength(3);
  });

  it.each([
    { answered: false, prompts: 2 },
    { answered: true, prompts: 1 },
  ])(
    "forwards sign-in to a client that supports URL elicitation and, when that client leaves, sends it again to another client only if it was not answered (answered: $answered)",
    async ({ answered, prompts }) => {
      const { app, appContext, fixture } = await createBridgeTarget();
      const { bridge, logs, signIns } = startBridge({
        appContext,
        email: fixture.actor.email,
        fetch: cuttableFetch(app).fetch,
        state: appContext.state,
        store: await tempConnectionStore(),
      });
      const elicitations: acp.CreateElicitationRequest[] = [];
      const elicited = deferred<acp.CreateElicitationRequest>();
      const joined = deferred();
      const signIn = (context: acp.ClientContext) =>
        context.request(acp.methods.agent.authenticate, { methodId: "junior" });
      const initialize = (context: acp.ClientContext) =>
        context.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { elicitation: { url: {} } },
        });

      const leaving = withBridgeClient(
        bridge,
        async (context) => {
          await initialize(context);
          void signIn(context).catch(() => undefined);
          await joined.promise;
        },
        {
          onElicitation: async (params) => {
            elicitations.push(params);
            elicited.resolve(params);
            if (answered) return { action: "accept" };
            return await new Promise<never>(() => undefined);
          },
        },
      );
      const loaded = await withBridgeClient(
        bridge,
        async (context) => {
          await elicited.promise;
          await initialize(context);
          const signedIn = signIn(context);
          await initialize(context);
          joined.resolve();
          await leaving;
          if (answered) {
            await authorizeFromElicitation(appContext, {
              email: fixture.actor.email,
              params: await elicited.promise,
              state: appContext.state,
            });
          }
          await signedIn;
          return await loadSession(context, await newSession(context));
        },
        {
          onElicitation: async (params) => {
            elicitations.push(params);
            return await authorizeFromElicitation(appContext, {
              email: fixture.actor.email,
              params,
              state: appContext.state,
            });
          },
        },
      );

      expect(loaded).toMatchObject({ configOptions: [{ id: "model" }] });
      expect(elicitations).toHaveLength(prompts);
      expect(
        logs.filter((line) =>
          /^Sign in at \S+ with verification code [0-9A-F]{4}-/.test(line),
        ),
      ).toHaveLength(prompts);
      expect(signIns).toHaveLength(0);
    },
  );

  it.each([true, false])(
    "replaces an unfinished browser sign-in after the client leaves (daemon restarted: %s)",
    async (restart) => {
      const { app, appContext, fixture } = await createBridgeTarget();
      const store = await tempConnectionStore();
      const accepted = deferred<number>();
      const start = () =>
        startBridge({
          appContext,
          email: fixture.actor.email,
          fetch: cuttableFetch(app, (message, status) => {
            if ("result" in message) accepted.resolve(status);
          }).fetch,
          state: appContext.state,
          store,
        });
      const first = start();
      const challenge = deferred<acp.CreateElicitationRequest>();
      const original = await withBridgeClient(
        first.bridge,
        async (context) => {
          await context.request(acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: { elicitation: { url: {} } },
          });
          void context
            .request(acp.methods.agent.authenticate, { methodId: "junior" })
            .catch(() => undefined);
          const params = await challenge.promise;
          await expect(accepted.promise).resolves.toBe(202);
          if (restart) first.bridge.close();
          return params;
        },
        {
          onElicitation: async (params) => {
            challenge.resolve(params);
            return { action: "accept" };
          },
        },
      );
      const next = restart ? start() : first;
      await withBridgeClient(next.bridge, async (context) => {
        await initializeWithoutElicitation(context);
        await context.request(acp.methods.agent.authenticate, {
          methodId: "junior",
        });
        await newSession(context);
      });
      expect(next.signIns).toHaveLength(1);
      await expect(
        authorizeFromElicitation(appContext, {
          email: fixture.actor.email,
          params: original,
          state: appContext.state,
        }),
      ).rejects.toThrow("ACP test authorization expired");
    },
  );

  it("keeps client MCP commands and credentials off the HTTP connection", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const transport = cuttableFetch(app);
    const requests: unknown[] = [];
    const { bridge } = startBridge({
      appContext,
      email: fixture.actor.email,
      fetch: async (input, init) => {
        if (init?.method === "POST") {
          const body: unknown = JSON.parse(String(init.body));
          if (body && typeof body === "object" && "params" in body) {
            requests.push(body.params);
          }
        }
        return await transport.fetch(input, init);
      },
      state: appContext.state,
      store: await tempConnectionStore(),
    });
    const setup: acp.NewSessionRequest = {
      cwd: "/client/workspace",
      _meta: { source: "desktop" },
      mcpServers: [
        {
          name: "t3-code",
          command: "/Applications/T3 Code",
          args: ["acp-mcp-bridge"],
          env: [
            { name: "T3_ACP_MCP_AUTHORIZATION", value: "private-sentinel" },
          ],
        },
      ],
    };
    const sessionId = await withBridgeClient(bridge, async (context) => {
      await initializeWithoutElicitation(context);
      const session = await context.request(
        acp.methods.agent.session.new,
        setup,
      );
      await context.request(acp.methods.agent.session.load, {
        ...setup,
        sessionId: session.sessionId,
      });
      return session.sessionId;
    });
    const remote = { ...setup, mcpServers: [] };
    expect(requests).toContainEqual(remote);
    expect(requests).toContainEqual({ ...remote, sessionId });
    expect(JSON.stringify(requests)).not.toContain("private-sentinel");
  });

  it("shares one signed-in connection between clients and keeps it through an outage and a restart", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const store = await tempConnectionStore();
    const start = (fetch: typeof globalThis.fetch) =>
      startBridge({
        appContext,
        email: fixture.actor.email,
        fetch,
        state: appContext.state,
        store,
      });
    const elicitations: acp.CreateElicitationRequest[] = [];

    const first = start(cuttableFetch(app).fetch);
    const sessions = await withBridgeClient(
      first.bridge,
      async (context) => {
        await context.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { elicitation: { url: {} } },
        });
        await expect(newSession(context)).rejects.toMatchObject({
          code: acp.RequestError.authRequired().code,
        });
        expect(elicitations).toHaveLength(0);
        await context.request(acp.methods.agent.authenticate, {
          methodId: "junior",
        });
        const own = await newSession(context);
        const other = await withBridgeClient(first.bridge, async (second) => {
          await initializeWithoutElicitation(second);
          return await newSession(second);
        });
        return [own, other];
      },
      {
        onElicitation: async (params) => {
          elicitations.push(params);
          return await authorizeFromElicitation(appContext, {
            email: fixture.actor.email,
            params,
            state: appContext.state,
          });
        },
      },
    );
    first.bridge.close();
    let offline = true;
    const transport = cuttableFetch(app);
    const second = start(async (input, init) => {
      if (offline && init?.method === "GET") throw new TypeError("offline");
      return await transport.fetch(input, init);
    });
    const restarted = await withBridgeClient(second.bridge, async (context) => {
      await initializeWithoutElicitation(context);
      await expect(newSession(context)).rejects.toThrow(
        "remote ACP connection closed",
      );
      offline = false;
      return await loadSession(context, sessions[0] ?? "");
    });

    expect(new Set(sessions).size).toBe(2);
    expect(elicitations).toHaveLength(1);
    expect(first.signIns).toHaveLength(0);
    expect(restarted).toMatchObject({ configOptions: [{ id: "model" }] });
    expect(
      second.logs.filter((line) => line.includes("stream unavailable")),
    ).toHaveLength(1);
    expect(second.signIns).toHaveLength(0);
  });

  it("rotates once across restarts and keeps active sign-ins past 30 days", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const store = await tempConnectionStore();
    const posted = deferred<number>();
    const start = () =>
      startBridge({
        appContext,
        email: fixture.actor.email,
        fetch: cuttableFetch(app, (message, status) => {
          if (
            "method" in message &&
            message.method === acp.methods.agent.session.prompt
          )
            posted.resolve(status);
        }).fetch,
        state: appContext.state,
        store,
      });
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const first = start();
    const id = await withBridgeClient(first.bridge, async (context) => {
      await initializeWithoutElicitation(context);
      return await newSession(context);
    });
    const original = await store.load();
    expect(original?.refreshToken).toBeTruthy();
    expect(original?.expiresAtMs).toBe(now + day / 24);
    first.bridge.close();
    vi.setSystemTime(now + 25 * day);
    const next = start();
    await withBridgeClient(next.bridge, async (context) => {
      await initializeWithoutElicitation(context);
      await Promise.all([loadSession(context, id), newSession(context)]);
      expect(next.signIns).toHaveLength(0);
      const rotated = await store.load();
      expect(rotated?.refreshToken).toBeTruthy();
      expect(rotated?.refreshToken).not.toBe(original?.refreshToken);
      expect(rotated?.cookie).not.toBe(original?.cookie);
      void queuePrompt(context, id, "Keep this connection active.");
      await expect(posted.promise).resolves.toBe(202);
    });
    next.bridge.close();
    vi.setSystemTime(now + 32 * day);
    const last = start();
    await withBridgeClient(last.bridge, async (context) => {
      await initializeWithoutElicitation(context);
      await newSession(context);
      expect(last.signIns).toHaveLength(0);
      vi.setSystemTime(now + 56 * day);
      await newSession(context);
      expect(last.signIns).toHaveLength(1);
    });
  });

  it("rejects token replay and revokes an idle installation after access expires", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const store = await tempConnectionStore();
    const { fetch } = cuttableFetch(app);
    const { bridge } = startBridge({
      appContext,
      email: fixture.actor.email,
      fetch,
      state: appContext.state,
      store,
    });
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await withBridgeClient(bridge, async (context) => {
      await initializeWithoutElicitation(context);
      await newSession(context);
      const first = await store.load();
      if (!first?.refreshToken) throw new Error("Missing refresh credential");
      const refresh = (stored: typeof first) =>
        refreshConnection(
          ACP_TEST_URL,
          stored,
          fetch,
          new AbortController().signal,
        );
      expect(
        await refresh({ ...first, connectionId: randomUUID() }),
      ).toBeUndefined();
      vi.setSystemTime(now + 56 * 60 * 1000);
      await Promise.all([newSession(context), newSession(context)]);
      const rotated = await store.load();
      if (!rotated) throw new Error("Missing rotated connection");
      expect(rotated.refreshToken).not.toBe(first.refreshToken);
      expect(await refresh(first)).toBeUndefined();
      expect(await refresh(rotated)).toBeUndefined();
      await newSession(context);
      const current = await store.load();
      if (!current) throw new Error("Missing new sign-in");
      expect(current.connectionId).not.toBe(first.connectionId);
      vi.setSystemTime(now + 3 * 60 * 60 * 1000);
      await context.request("_junior/acp/logout", {});
      expect(await store.load()).toBeUndefined();
      expect(await refresh(current)).toBeUndefined();
    });
  });

  it("takes over the streams of a process that stopped without closing them", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const store = await tempConnectionStore();
    const start = (fetch: typeof globalThis.fetch) =>
      startBridge({
        appContext,
        email: fixture.actor.email,
        fetch,
        state: appContext.state,
        store,
      });
    const stopped = start(async (input, init) => {
      const request = new Request(input, init);
      return await app.fetch(
        request.method === "GET"
          ? new Request(request, { signal: new AbortController().signal })
          : request,
      );
    });
    const sessionId = await withBridgeClient(
      stopped.bridge,
      async (context) => {
        await initializeWithoutElicitation(context);
        return await newSession(context);
      },
    );
    stopped.bridge.close();

    const next = start(cuttableFetch(app).fetch);
    const loaded = await withBridgeClient(next.bridge, async (context) => {
      await initializeWithoutElicitation(context);
      return await loadSession(context, sessionId);
    });

    expect(loaded).toMatchObject({ configOptions: [{ id: "model" }] });
    expect(stopped.signIns).toHaveLength(1);
    expect(next.signIns).toHaveLength(0);
  });

  it("reconnects ended streams while a client waits for a prompt", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const transport = cuttableFetch(app);
    const store = await tempConnectionStore();
    let connectionId: string | undefined;
    let slowSessionOpen = false;
    const posted: string[] = [];
    const { bridge, signIns } = startBridge({
      appContext,
      email: fixture.actor.email,
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (init?.method === "POST") {
          const body: unknown = JSON.parse(String(init.body));
          if (body && typeof body === "object" && "method" in body) {
            posted.push(String(body.method));
          }
        } else if (slowSessionOpen && headers.has("Acp-Session-Id")) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        return await transport.fetch(input, init);
      },
      state: appContext.state,
      store: {
        ...store,
        save: async (connection) => {
          connectionId = connection.connectionId;
          await store.save(connection);
        },
      },
    });
    await withBridgeClient(bridge, async (context) => {
      await initializeWithoutElicitation(context);
      const sessionId = await newSession(context);
      expect(transport.cut("connection")).toBe(1);
      await expect(newSession(context)).resolves.toMatch(/^local:acp:/);

      const waiting = queuePrompt(
        context,
        sessionId,
        "Prompt during a stream cut.",
      );
      const cursorKey = `junior:acp:v1:connection:${connectionId}:stream:session:${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}:cursor`;
      await vi.waitFor(async () => {
        expect(await appContext.state.get(cursorKey)).toBeTruthy();
      });
      const sessionStreams = transport.opened("session");
      expect(transport.cut("session")).toBe(1);
      await vi.waitFor(() => {
        expect(transport.opened("session")).toBe(sessionStreams + 1);
      });
      await expect(loadSession(context, "local:acp:bad")).rejects.toThrow(
        "HTTP 400",
      );
      await expect(
        Promise.race([waiting, Promise.resolve("waiting")]),
      ).resolves.toBe("waiting");

      const stopped = await newSession(context);
      slowSessionOpen = true;
      void context
        .request(acp.methods.agent.session.prompt, {
          sessionId: stopped,
          prompt: [{ type: "text", text: "Prompt to stop at once." }],
        })
        .catch(() => undefined);
      await context.notify(acp.methods.agent.session.cancel, {
        sessionId: stopped,
      });
      await vi.waitFor(() => {
        expect(posted.slice(-2)).toContain(acp.methods.agent.session.cancel);
        expect(posted.slice(-2)).toContain(acp.methods.agent.session.prompt);
      });
      expect(posted.slice(-2)).toEqual([
        acp.methods.agent.session.prompt,
        acp.methods.agent.session.cancel,
      ]);
    });

    const sessionStreams = transport.opened("session");
    expect(transport.cut("session")).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(transport.opened("session")).toBe(sessionStreams);
    expect(signIns).toHaveLength(1);
  });
});
