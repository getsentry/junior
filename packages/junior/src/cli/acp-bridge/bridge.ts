import { randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import * as z from "zod";
import {
  connectionExpiry,
  type AcpConnectionStore,
  type StoredAcpConnection,
} from "./connection-store";
import type { AcpSignIn } from "./sign-in";

const CONNECTION_HEADER = "Acp-Connection-Id";
const SESSION_HEADER = "Acp-Session-Id";
const DEFAULT_AUTH_METHOD_ID = "junior";
const AUTH_REQUIRED_CODE = acp.RequestError.authRequired().code;
const REMOTE_LOST = "AcpRemoteLost";
const STREAM_ENDED_MESSAGE =
  "The remote ACP live stream closed before this reply finished. Hosted streams end after about 5 minutes. The Turn keeps running: load this session again to see the reply.";

export type AcpBridgeOptions = {
  fetch?: typeof globalThis.fetch;
  log: (line: string) => void;
  signIn: AcpSignIn;
  store: AcpConnectionStore;
  streamRetry?: { delayMs: number; maxWaitMs: number };
  url: string;
};

type Remote = {
  abort: AbortController;
  connectionId: string;
  cookie: string;
  initializeResult: Record<string, unknown>;
  lost: boolean;
  sessionStreams: Map<string, Promise<void>>;
};

export type AcpBridge = {
  attach(client: acp.Stream): Promise<void>;
  clientCount(): number;
  close(): void;
};

type Client = {
  handlesUrlElicitation: boolean;
  send: (message: acp.AnyMessage) => void;
};

type Pending = {
  client?: Client;
  clientId?: acp.JsonRpcId;
  remote: Remote;
  resolve: (response: acp.AnyResponse) => void;
  sessionId?: string;
};

const jsonRpcIdSchema = z.union([z.string(), z.number(), z.null()]);
const objectSchema = z.record(z.string(), z.unknown());
const sessionParamsSchema = z.object({ sessionId: z.string() });
const sessionResultSchema = z.object({
  result: z.object({ sessionId: z.string() }),
});
const authMethodsSchema = z.object({
  authMethods: z.array(z.object({ id: z.string() })).min(1),
});
const urlElicitationCapabilitySchema = z.object({
  clientCapabilities: z.object({
    elicitation: z.object({ url: z.object({}) }),
  }),
});
const initializeParamsSchema = z.looseObject({
  clientCapabilities: z
    .looseObject({ elicitation: z.looseObject({}).optional() })
    .optional(),
});
const forwardedElicitationSchema = z.looseObject({
  elicitationId: z.string(),
  requestId: jsonRpcIdSchema,
});
const elicitationCompleteSchema = z.object({ elicitationId: z.string() });
const initializeResponseSchema = z.union([
  z.object({ result: objectSchema }),
  z.object({
    error: z.object({
      code: z.number(),
      data: z.unknown().optional(),
      message: z.string(),
    }),
  }),
]);

const urlElicitationSchema = z.object({
  message: z.string().optional(),
  mode: z.literal("url"),
  url: z.string(),
});

function isAnyMessage(value: unknown): value is acp.AnyMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "jsonrpc" in value &&
    value.jsonrpc === "2.0" &&
    ("method" in value || "id" in value)
  );
}

function isRequest(message: acp.AnyMessage): message is acp.AnyRequest {
  return "method" in message && "id" in message;
}

function sessionIdOf(params: unknown): string | undefined {
  const parsed = sessionParamsSchema.safeParse(params);
  return parsed.success ? parsed.data.sessionId : undefined;
}

function idKey(id: acp.JsonRpcId): string {
  return `${typeof id}:${String(id)}`;
}

function errorResponse(
  id: acp.JsonRpcId,
  error: acp.RequestError,
): acp.AnyResponse {
  return { jsonrpc: "2.0", id, error: error.toErrorResponse() };
}

function remoteLostError(reason: string): Error {
  const error = new Error(`The remote ACP connection closed: ${reason}`);
  error.name = REMOTE_LOST;
  return error;
}

function isRemoteLost(error: unknown): boolean {
  return error instanceof Error && error.name === REMOTE_LOST;
}

function toRequestError(error: unknown): acp.RequestError {
  return error instanceof acp.RequestError
    ? error
    : acp.RequestError.internalError(
        undefined,
        error instanceof Error ? error.message : String(error),
      );
}

function isAuthRequired(response: acp.AnyResponse): boolean {
  return "error" in response && response.error.code === AUTH_REQUIRED_CODE;
}

function authMethodId(initializeResult: Record<string, unknown>): string {
  const parsed = authMethodsSchema.safeParse(initializeResult);
  return parsed.success
    ? (parsed.data.authMethods[0]?.id ?? DEFAULT_AUTH_METHOD_ID)
    : DEFAULT_AUTH_METHOD_ID;
}

function streamHeaders(
  target: { connectionId: string; cookie: string },
  sessionId: string | undefined,
  base: Record<string, string>,
): Headers {
  const headers = new Headers(base);
  headers.set(CONNECTION_HEADER, target.connectionId);
  headers.set("Cookie", target.cookie);
  if (sessionId) headers.set(SESSION_HEADER, sessionId);
  return headers;
}

function responseCookies(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0]?.trim())
    .filter((value): value is string => Boolean(value))
    .join("; ");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function* readSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<acp.AnyMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      // oxlint-disable-next-line no-await-in-loop -- SSE events arrive in order on one stream.
      const chunk = await reader.read();
      if (chunk.done) return;
      buffer += decoder
        .decode(chunk.value, { stream: true })
        .replaceAll("\r\n", "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const event = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = event
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) {
          const message: unknown = JSON.parse(data);
          if (isAnyMessage(message)) yield message;
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function createAcpBridge(options: AcpBridgeOptions): AcpBridge {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const retry = options.streamRetry ?? { delayMs: 500, maxWaitMs: 400_000 };
  const idPrefix = `bridge-${randomUUID().slice(0, 8)}`;
  const pending = new Map<string, Pending>();
  const clients = new Set<Client>();
  const sessionOwners = new Map<string, Client>();
  const elicitationOwners = new Map<string, Client>();
  let nextId = 0;
  let posts = Promise.resolve();
  let remote: Remote | undefined;
  let connecting: Promise<Remote> | undefined;
  let authenticating: Promise<acp.AnyResponse> | undefined;
  let initializeParams: Record<string, unknown> = {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: {},
  };
  let closed = false;

  function resolvePending(
    match: (entry: Pending) => boolean,
    message: string,
  ): void {
    for (const [key, entry] of pending) {
      if (!match(entry)) continue;
      pending.delete(key);
      entry.resolve(
        errorResponse(null, acp.RequestError.internalError(undefined, message)),
      );
    }
  }

  function loseRemote(target: Remote, reason: string): void {
    if (target.lost) return;
    target.lost = true;
    target.abort.abort();
    if (remote === target) remote = undefined;
    options.log(`ACP connection lost: ${reason}`);
    void options.store
      .remove(options.url, target.connectionId)
      .catch(() => undefined);
    resolvePending(
      (entry) => entry.remote === target,
      `The remote ACP connection closed: ${reason}`,
    );
  }

  async function post(
    target: Remote,
    message: acp.AnyMessage,
    sessionId?: string,
  ): Promise<void> {
    const run = posts.then(async () => {
      if (target.lost) throw remoteLostError("connection closed");
      const response = await fetchImpl(options.url, {
        method: "POST",
        headers: streamHeaders(target, sessionId, {
          "Content-Type": "application/json",
        }),
        body: JSON.stringify(message),
        signal: target.abort.signal,
      });
      if (response.status === 401 || response.status === 404) {
        await response.body?.cancel();
        loseRemote(target, `HTTP ${response.status}`);
        throw remoteLostError(`HTTP ${response.status}`);
      }
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(
          `ACP POST returned HTTP ${response.status}${text ? `: ${text}` : ""}`,
        );
      }
      await response.body?.cancel();
    });
    posts = run.catch(() => undefined);
    await run;
  }

  function answerServerRequest(
    target: Remote,
    id: acp.JsonRpcId,
    reply: { result: unknown } | { error: acp.RequestError },
  ): void {
    const message: acp.AnyMessage =
      "result" in reply
        ? { jsonrpc: "2.0", id, result: reply.result }
        : errorResponse(id, reply.error);
    void post(target, message).catch((error: unknown) => {
      options.log(`Could not answer the remote ACP agent: ${String(error)}`);
    });
  }

  function handleElicitation(target: Remote, message: acp.AnyRequest): void {
    const parsed = forwardedElicitationSchema.safeParse(message.params);
    const entry = parsed.success
      ? pending.get(idKey(parsed.data.requestId))
      : undefined;
    if (
      parsed.success &&
      entry?.client?.handlesUrlElicitation &&
      clients.has(entry.client) &&
      entry.clientId !== undefined
    ) {
      elicitationOwners.set(parsed.data.elicitationId, entry.client);
      entry.client.send({
        ...message,
        params: { ...parsed.data, requestId: entry.clientId },
      });
      return;
    }
    void (async () => {
      try {
        await options.signIn(urlElicitationSchema.parse(message.params));
        return { action: "accept" } satisfies acp.CreateElicitationResponse;
      } catch (error) {
        options.log(`Sign-in failed: ${String(error)}`);
        return { action: "decline" } satisfies acp.CreateElicitationResponse;
      }
    })().then((result) => answerServerRequest(target, message.id, { result }));
  }

  function ownerOf(message: acp.AnyRequest | acp.AnyNotification) {
    const sessionId = sessionIdOf(message.params);
    return sessionId ? sessionOwners.get(sessionId) : [...clients].at(-1);
  }

  function handleServerMessage(target: Remote, message: acp.AnyMessage): void {
    if (isRequest(message)) {
      if (message.method === acp.methods.client.elicitation.create) {
        handleElicitation(target, message);
        return;
      }
      const owner = ownerOf(message);
      if (owner) {
        owner.send(message);
      } else {
        answerServerRequest(target, message.id, {
          error: acp.RequestError.internalError(
            undefined,
            "No ACP client is attached to this session",
          ),
        });
      }
      return;
    }
    if ("method" in message) {
      if (message.method === acp.methods.client.elicitation.complete) {
        const parsed = elicitationCompleteSchema.safeParse(message.params);
        if (!parsed.success) return;
        const owner = elicitationOwners.get(parsed.data.elicitationId);
        elicitationOwners.delete(parsed.data.elicitationId);
        owner?.send(message);
        return;
      }
      if (sessionIdOf(message.params)) {
        ownerOf(message)?.send(message);
        return;
      }
      for (const client of clients) client.send(message);
      return;
    }
    const key = idKey(message.id);
    const entry = pending.get(key);
    if (!entry) return;
    pending.delete(key);
    entry.resolve(message);
  }

  function openStream(target: Remote, sessionId?: string): Promise<void> {
    return new Promise<void>((resolveOpen, rejectOpen) => {
      let opened = false;
      void (async () => {
        let attempt = 0;
        let windowStartedAt = Date.now();
        /* oxlint-disable no-await-in-loop -- Reconnect one stream at a time. */
        while (!target.lost && !closed) {
          const response = await fetchImpl(options.url, {
            method: "GET",
            headers: streamHeaders(target, sessionId, {
              Accept: "text/event-stream",
            }),
            signal: target.abort.signal,
          }).catch(() => undefined);
          if (target.lost || closed) {
            await response?.body?.cancel();
            break;
          }
          if (response?.status === 401 || response?.status === 404) {
            await response.body?.cancel();
            loseRemote(target, `HTTP ${response.status}`);
            break;
          }
          if (!response?.ok || !response.body) {
            await response?.body?.cancel();
            if (Date.now() - windowStartedAt > retry.maxWaitMs) {
              loseRemote(
                target,
                `stream unavailable (HTTP ${response?.status ?? "error"})`,
              );
              break;
            }
            if (attempt === 0) {
              options.log(
                `ACP stream returned HTTP ${response?.status ?? "error"}; retrying`,
              );
            }
            await sleep(
              retry.delayMs * Math.min(2 ** attempt, 16),
              target.abort.signal,
            );
            attempt += 1;
            continue;
          }
          opened = true;
          resolveOpen();
          try {
            for await (const message of readSse(response.body)) {
              handleServerMessage(target, message);
            }
          } catch {}
          if (target.lost || closed) break;
          attempt = 0;
          windowStartedAt = Date.now();
          if (sessionId) {
            target.sessionStreams.delete(sessionId);
            resolvePending(
              (entry) =>
                entry.remote === target && entry.sessionId === sessionId,
              STREAM_ENDED_MESSAGE,
            );
            options.log("ACP session stream ended");
            break;
          }
          options.log("ACP connection stream ended; reconnecting");
        }
        /* oxlint-enable no-await-in-loop */
        if (!opened) rejectOpen(remoteLostError("stream did not open"));
      })();
    });
  }

  async function ensureSessionStream(
    target: Remote,
    sessionId: string,
  ): Promise<void> {
    let ready = target.sessionStreams.get(sessionId);
    if (!ready) {
      ready = openStream(target, sessionId);
      target.sessionStreams.set(sessionId, ready);
      ready.catch(() => {
        if (target.sessionStreams.get(sessionId) === ready) {
          target.sessionStreams.delete(sessionId);
        }
      });
    }
    await ready;
  }

  function createRemote(stored: StoredAcpConnection): Remote {
    return {
      abort: new AbortController(),
      connectionId: stored.connectionId,
      cookie: stored.cookie,
      initializeResult: stored.initializeResult,
      lost: false,
      sessionStreams: new Map(),
    };
  }

  async function initializeFreshRemote(): Promise<Remote> {
    const parsedParams = initializeParamsSchema.safeParse(initializeParams);
    const capabilities = parsedParams.success
      ? (parsedParams.data.clientCapabilities ?? {})
      : {};
    const response = await fetchImpl(options.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: `${idPrefix}-initialize`,
        method: acp.methods.agent.initialize,
        params: {
          ...initializeParams,
          clientCapabilities: {
            ...capabilities,
            elicitation: { ...capabilities.elicitation, url: {} },
          },
        },
      }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `ACP initialize returned HTTP ${response.status}${text ? `: ${text}` : ""}`,
      );
    }
    const body = initializeResponseSchema.parse(await response.json());
    if ("error" in body) {
      throw new acp.RequestError(
        body.error.code,
        body.error.message,
        body.error.data,
      );
    }
    const connectionId = response.headers.get(CONNECTION_HEADER);
    if (!connectionId) {
      throw new Error("ACP initialize returned no Acp-Connection-Id");
    }
    const stored: StoredAcpConnection = {
      connectionId,
      cookie: responseCookies(response),
      expiresAtMs: connectionExpiry(),
      initializeResult: body.result,
    };
    const target = createRemote(stored);
    await openStream(target);
    await options.store.save(options.url, stored);
    return target;
  }

  async function initializeRemote(): Promise<Remote> {
    const stored = await options.store.load(options.url);
    if (stored) {
      const target = createRemote(stored);
      try {
        await openStream(target);
        return target;
      } catch {}
    }
    return await initializeFreshRemote();
  }

  async function connect(): Promise<Remote> {
    if (remote && !remote.lost) return remote;
    connecting ??= initializeRemote()
      .then((target) => {
        remote = target;
        return target;
      })
      .finally(() => {
        connecting = undefined;
      });
    return await connecting;
  }

  async function call(
    message: Omit<acp.AnyRequest, "id">,
    origin?: { client: Client; id: acp.JsonRpcId },
  ): Promise<acp.AnyResponse> {
    const target = await connect();
    nextId += 1;
    const id = `${idPrefix}-${nextId}`;
    const sessionId = sessionIdOf(message.params);
    const response = new Promise<acp.AnyResponse>((resolve) => {
      const entry: Pending = { remote: target, resolve };
      if (origin) {
        entry.client = origin.client;
        entry.clientId = origin.id;
      }
      if (sessionId) entry.sessionId = sessionId;
      pending.set(idKey(id), entry);
    });
    try {
      if (sessionId) await ensureSessionStream(target, sessionId);
      await post(target, { ...message, id }, sessionId);
    } catch (error) {
      pending.delete(idKey(id));
      throw error;
    }
    return await response;
  }

  async function authenticate(): Promise<acp.AnyResponse> {
    authenticating ??= connect()
      .then(
        async (target) =>
          await call({
            jsonrpc: "2.0",
            method: acp.methods.agent.authenticate,
            params: { methodId: authMethodId(target.initializeResult) },
          }),
      )
      .finally(() => {
        authenticating = undefined;
      });
    return await authenticating;
  }

  async function callWithRecovery(
    client: Client,
    message: acp.AnyRequest,
  ): Promise<acp.AnyResponse> {
    const send = async () => await call(message, { client, id: message.id });
    const response = await send().catch(async (error: unknown) => {
      if (!isRemoteLost(error)) throw error;
      return await send();
    });
    if (
      !isAuthRequired(response) ||
      message.method === acp.methods.agent.authenticate
    ) {
      return response;
    }
    const signedIn = await authenticate();
    return "error" in signedIn ? signedIn : await send();
  }

  async function forwardRequest(
    client: Client,
    message: acp.AnyRequest,
  ): Promise<void> {
    const sessionId = sessionIdOf(message.params);
    if (sessionId) sessionOwners.set(sessionId, client);
    let response: acp.AnyResponse;
    try {
      response = await callWithRecovery(client, message);
    } catch (error) {
      response = errorResponse(message.id, toRequestError(error));
    }
    const created = sessionResultSchema.safeParse(response);
    if (created.success)
      sessionOwners.set(created.data.result.sessionId, client);
    if (
      message.method === acp.methods.agent.authenticate &&
      "result" in response &&
      remote
    ) {
      await options.store
        .renew(options.url, remote.connectionId)
        .catch(() => undefined);
    }
    client.send({ ...response, id: message.id });
  }

  async function initialize(
    client: Client,
    message: acp.AnyRequest,
  ): Promise<void> {
    const params = objectSchema.safeParse(message.params);
    if (params.success) initializeParams = params.data;
    client.handlesUrlElicitation =
      urlElicitationCapabilitySchema.safeParse(initializeParams).success;
    try {
      const cached =
        remote?.initializeResult ??
        (await options.store.load(options.url))?.initializeResult;
      const result = cached ?? (await connect()).initializeResult;
      client.send({ jsonrpc: "2.0", id: message.id, result });
      if (cached) {
        void connect().catch((error: unknown) => {
          options.log(`Could not connect to remote ACP: ${String(error)}`);
        });
      }
    } catch (error) {
      client.send(errorResponse(message.id, toRequestError(error)));
    }
  }

  async function forwardWithoutResponse(
    message: acp.AnyMessage,
  ): Promise<void> {
    const target = await connect();
    const sessionId =
      "method" in message ? sessionIdOf(message.params) : undefined;
    await post(target, message, sessionId);
  }

  function handleClientMessage(client: Client, message: acp.AnyMessage): void {
    if (isRequest(message)) {
      if (message.method === acp.methods.agent.initialize) {
        void initialize(client, message);
        return;
      }
      void forwardRequest(client, message);
      return;
    }
    void forwardWithoutResponse(message).catch((error: unknown) => {
      options.log(`Could not forward a client message: ${String(error)}`);
    });
  }

  function detach(client: Client): void {
    clients.delete(client);
    for (const [key, owner] of sessionOwners) {
      if (owner === client) sessionOwners.delete(key);
    }
    for (const [key, owner] of elicitationOwners) {
      if (owner === client) elicitationOwners.delete(key);
    }
  }

  async function attach(stream: acp.Stream): Promise<void> {
    const writer = stream.writable.getWriter();
    let writes = Promise.resolve();
    const client: Client = {
      handlesUrlElicitation: false,
      send: (message) => {
        if (!clients.has(client)) return;
        writes = writes
          .then(async () => await writer.write(message))
          .catch((error: unknown) => {
            options.log(`Could not write to the ACP client: ${String(error)}`);
          });
      },
    };
    clients.add(client);
    const reader = stream.readable.getReader();
    try {
      while (true) {
        // oxlint-disable-next-line no-await-in-loop -- Client messages are handled in arrival order.
        const next = await reader.read();
        if (next.done) break;
        handleClientMessage(client, next.value);
      }
    } catch (error) {
      options.log(`ACP client stream failed: ${String(error)}`);
    } finally {
      detach(client);
      reader.releaseLock();
      await writes;
      await writer.close().catch(() => undefined);
    }
  }

  return {
    attach,
    clientCount: () => clients.size,
    close: () => {
      closed = true;
      remote?.abort.abort();
      remote = undefined;
    },
  };
}
