import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import type { AppContext } from "@/app/context";
import type { StateAdapter } from "chat";
import type { Hono } from "hono";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { runAcpBridge } from "@/cli/acp-bridge/bridge";
import {
  createFileAcpConnectionStore,
  type AcpConnectionStore,
} from "@/cli/acp-bridge/connection-store";
import { createThreadFixture } from "../fixtures/thread";
import {
  ACP_TEST_URL,
  authorizeFromElicitation,
  createAcpTestApp,
} from "../fixtures/acp-http";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

type CuttableFetch = {
  cut: (kind: "connection" | "session") => number;
  fetch: typeof globalThis.fetch;
};

function cuttableFetch(app: Hono): CuttableFetch {
  const open = new Set<{ cut: () => void; session: boolean }>();
  return {
    cut: (kind) => {
      const targets = [...open].filter(
        (entry) => entry.session === (kind === "session"),
      );
      for (const entry of targets) entry.cut();
      return targets.length;
    },
    fetch: async (input, init) => {
      const response = await app.fetch(new Request(input, init));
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
  bridged: Promise<void>;
  end: () => void;
  input: WritableStream<Uint8Array>;
  output: ReadableStream<Uint8Array>;
  signIns: { message?: string | undefined; url: string }[];
} {
  let inputController!: ReadableStreamDefaultController<Uint8Array>;
  const bridgeInput = new ReadableStream<Uint8Array>({
    start: (controller) => {
      inputController = controller;
    },
  });
  const fromBridge = new TransformStream<Uint8Array, Uint8Array>();
  const signIns: { message?: string | undefined; url: string }[] = [];
  const bridged = runAcpBridge({
    client: acp.ndJsonStream(fromBridge.writable, bridgeInput),
    fetch: args.fetch,
    log: () => undefined,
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
  return {
    bridged,
    end: () => {
      try {
        inputController.close();
      } catch {}
    },
    input: new WritableStream<Uint8Array>({
      write: (chunk) => inputController.enqueue(chunk),
    }),
    output: fromBridge.readable,
    signIns,
  };
}

async function withBridgeClient<T>(
  bridge: ReturnType<typeof startBridge>,
  run: (context: acp.ClientContext) => Promise<T>,
  handlers: {
    onElicitation?: (
      params: acp.CreateElicitationRequest,
    ) => Promise<acp.CreateElicitationResponse>;
    onUpdate?: (update: acp.SessionUpdate) => void;
  } = {},
): Promise<T> {
  const stream = acp.ndJsonStream(bridge.input, bridge.output);
  try {
    let client = acp.client({ name: "stdio-test-client" });
    if (handlers.onElicitation) {
      const onElicitation = handlers.onElicitation;
      client = client.onRequest(
        acp.methods.client.elicitation.create,
        async (context) => await onElicitation(context.params),
      );
    }
    return await client
      .onNotification(acp.methods.client.session.update, (context) => {
        handlers.onUpdate?.(context.params.update);
      })
      .connectWith(stream, run);
  } finally {
    bridge.end();
    await bridge.bridged;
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

async function tempConnectionStore(): Promise<AcpConnectionStore> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "junior-acp-bridge-"));
  onTestFinished(() => fs.rm(dir, { force: true, recursive: true }));
  return createFileAcpConnectionStore(dir);
}

async function createBridgeTarget() {
  const fixture = await createThreadFixture(testApp());
  const { app, context: appContext } = await createAcpTestApp({
    conversationWorkQueue: () => fixture.queue,
  });
  await appContext.state.connect();
  return { app, appContext, fixture };
}

async function queuePrompt(
  context: acp.ClientContext,
  sessionId: string,
  text: string,
  queue: { hasQueuedMessages: () => boolean },
): Promise<{ settled: Promise<unknown> }> {
  const prompt = context
    .request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text }],
    })
    .catch((error: unknown) => error);
  await vi.waitFor(() => {
    expect(queue.hasQueuedMessages()).toBe(true);
  });
  return { settled: prompt };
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
  it("frames newline-delimited JSON-RPC and passes unknown methods through after sign-in", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const bridge = startBridge({
      appContext,
      email: fixture.actor.email,
      fetch: cuttableFetch(app).fetch,
      state: appContext.state,
      store: await tempConnectionStore(),
    });
    const writer = bridge.input.getWriter();
    const reader = bridge.output.getReader();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let buffered = "";
    const nextLine = async (): Promise<Record<string, unknown>> => {
      while (!buffered.includes("\n")) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Bridge output ended");
        buffered += decoder.decode(chunk.value, { stream: true });
      }
      const newline = buffered.indexOf("\n");
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      return JSON.parse(line) as Record<string, unknown>;
    };
    const initialize = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} },
    });

    await writer.write(encoder.encode(initialize.slice(0, 20)));
    await writer.write(encoder.encode(`${initialize.slice(20)}\n`));
    await expect(nextLine()).resolves.toMatchObject({
      id: 1,
      result: {
        protocolVersion: acp.PROTOCOL_VERSION,
        authMethods: [expect.objectContaining({ id: "junior" })],
      },
    });
    await writer.write(
      encoder.encode(
        `${JSON.stringify({ jsonrpc: "2.0", id: "custom", method: "_junior/unknown", params: {} })}\n`,
      ),
    );
    await expect(nextLine()).resolves.toMatchObject({
      id: "custom",
      error: { code: -32601 },
    });
    expect(bridge.signIns).toHaveLength(1);

    bridge.end();
    await bridge.bridged;
  });

  it("forwards sign-in to a client that supports URL elicitation and routes session messages", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const bridge = startBridge({
      appContext,
      email: fixture.actor.email,
      fetch: cuttableFetch(app).fetch,
      state: appContext.state,
      store: await tempConnectionStore(),
    });
    const elicitations: acp.CreateElicitationRequest[] = [];

    const loaded = await withBridgeClient(
      bridge,
      async (context) => {
        await context.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { elicitation: { url: {} } },
        });
        await context.request(acp.methods.agent.authenticate, {
          methodId: "junior",
        });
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

    expect(loaded).toEqual({});
    expect(elicitations).toHaveLength(1);
    expect(bridge.signIns).toHaveLength(0);
  });

  it("signs in for a client that skips authenticate and reuses the stored connection after a restart", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const store = await tempConnectionStore();
    const start = () =>
      startBridge({
        appContext,
        email: fixture.actor.email,
        fetch: cuttableFetch(app).fetch,
        state: appContext.state,
        store,
      });

    const first = start();
    const firstSession = await withBridgeClient(first, async (context) => {
      await context.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { elicitation: { url: {} } },
      });
      return await newSession(context);
    });
    const second = start();
    const secondSession = await withBridgeClient(second, async (context) => {
      await initializeWithoutElicitation(context);
      return await newSession(context);
    });

    expect(first.signIns).toHaveLength(1);
    expect(second.signIns).toHaveLength(0);
    expect(secondSession).not.toBe(firstSession);
  });

  it("reconnects ended streams and fails only the prompt whose stream ended", async () => {
    const { app, appContext, fixture } = await createBridgeTarget();
    const transport = cuttableFetch(app);
    const store = await tempConnectionStore();
    let connectionId: string | undefined;
    const bridge = startBridge({
      appContext,
      email: fixture.actor.email,
      fetch: transport.fetch,
      state: appContext.state,
      store: {
        ...store,
        save: async (url, connection) => {
          connectionId = connection.connectionId;
          await store.save(url, connection);
        },
      },
    });
    await withBridgeClient(bridge, async (context) => {
      await initializeWithoutElicitation(context);
      const sessionId = await newSession(context);
      expect(transport.cut("connection")).toBe(1);
      await expect(newSession(context)).resolves.toMatch(/^local:acp:/);

      const lost = await queuePrompt(
        context,
        sessionId,
        "Prompt during a stream cut.",
        fixture.queue,
      );
      const cursorKey = `junior:acp:v1:connection:${connectionId}:stream:session:${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}:cursor`;
      await vi.waitFor(async () => {
        expect(await appContext.state.get(cursorKey)).toBeTruthy();
      });
      expect(transport.cut("session")).toBe(1);
      await expect(lost.settled).resolves.toMatchObject({
        message: expect.stringContaining("live stream closed"),
      });
      await expect(loadSession(context, sessionId)).resolves.toEqual({});
    });

    expect(bridge.signIns).toHaveLength(1);
  });
});
