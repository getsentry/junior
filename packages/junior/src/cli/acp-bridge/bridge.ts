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
  client: acp.Stream;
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

type Pending = {
  clientId?: acp.JsonRpcId;
  remote: Remote;
  resolve: (response: acp.AnyResponse) => void;
  sessionId?: string;
};

const jsonRpcIdSchema = z.union([z.string(), z.number(), z.null()]);
const objectSchema = z.record(z.string(), z.unknown());
const sessionParamsSchema = z.object({ sessionId: z.string() });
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
  requestId: jsonRpcIdSchema.optional(),
});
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

function isNotification(
  message: acp.AnyMessage,
): message is acp.AnyNotification {
  return "method" in message && !("id" in message);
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

export async function runAcpBridge(options: AcpBridgeOptions): Promise<void> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const retry = options.streamRetry ?? { delayMs: 500, maxWaitMs: 90_000 };
  const idPrefix = `bridge-${randomUUID().slice(0, 8)}`;
  const pending = new Map<string, Pending>();
  const writer = options.client.writable.getWriter();
  let nextId = 0;
  let clientWrites = Promise.resolve();
  let posts = Promise.resolve();
  let remote: Remote | undefined;
  let connecting: Promise<Remote> | undefined;
  let authenticating: Promise<acp.AnyResponse> | undefined;
  let clientInitializeParams: Record<string, unknown> = {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: {},
  };
  let clientHandlesUrlElicitation = false;
  let closed = false;

  function sendToClient(message: acp.AnyMessage): void {
    clientWrites = clientWrites
      .then(async () => await writer.write(message))
      .catch((error: unknown) => {
        options.log(`Could not write to the ACP client: ${String(error)}`);
      });
  }

  function resolvePending(
    match: (entry: Pending) => boolean,
    message: string,
  ): void {
    for (const [key, entry] of pending) {
      if (!match(entry)) continue;
      pending.delete(key);
      entry.resolve(
        errorResponse(key, acp.RequestError.internalError(undefined, message)),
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

  function handleElicitation(target: Remote, message: acp.AnyRequest): void {
    if (clientHandlesUrlElicitation) {
      const parsed = forwardedElicitationSchema.safeParse(message.params);
      const { requestId, ...rest } = parsed.success ? parsed.data : {};
      const clientId =
        requestId === undefined
          ? undefined
          : pending.get(idKey(requestId))?.clientId;
      sendToClient({
        ...message,
        params:
          clientId === undefined ? rest : { ...rest, requestId: clientId },
      });
      return;
    }
    void (async () => {
      let result: acp.CreateElicitationResponse;
      try {
        await options.signIn(urlElicitationSchema.parse(message.params));
        result = { action: "accept" };
      } catch (error) {
        options.log(`Sign-in failed: ${String(error)}`);
        result = { action: "decline" };
      }
      await post(target, { jsonrpc: "2.0", id: message.id, result });
    })().catch((error: unknown) => {
      options.log(`Could not answer sign-in: ${String(error)}`);
    });
  }

  function handleServerMessage(target: Remote, message: acp.AnyMessage): void {
    if (isRequest(message)) {
      if (message.method === acp.methods.client.elicitation.create) {
        handleElicitation(target, message);
        return;
      }
      sendToClient(message);
      return;
    }
    if (isNotification(message)) {
      if (
        message.method === acp.methods.client.elicitation.complete &&
        !clientHandlesUrlElicitation
      ) {
        return;
      }
      sendToClient(message);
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
    const parsedParams = initializeParamsSchema.safeParse(
      clientInitializeParams,
    );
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
          ...clientInitializeParams,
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
    const stored = await options.store.claim(options.url);
    if (stored) {
      const target = createRemote(stored);
      try {
        await openStream(target);
        return target;
      } catch {
        await options.store.remove(options.url, stored.connectionId);
      }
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
    clientId?: acp.JsonRpcId,
  ): Promise<acp.AnyResponse> {
    const target = await connect();
    nextId += 1;
    const id = `${idPrefix}-${nextId}`;
    const sessionId = sessionIdOf(message.params);
    const response = new Promise<acp.AnyResponse>((resolve) => {
      const entry: Pending = { remote: target, resolve };
      if (clientId !== undefined) entry.clientId = clientId;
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
    message: acp.AnyRequest,
  ): Promise<acp.AnyResponse> {
    let response: acp.AnyResponse | undefined;
    for (const attempt of [0, 1]) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- Retry only after the first attempt fails.
        response = await call(message, message.id);
      } catch (error) {
        if (
          attempt === 0 &&
          error instanceof Error &&
          error.name === REMOTE_LOST
        ) {
          continue;
        }
        throw error;
      }
      if (
        attempt === 0 &&
        isAuthRequired(response) &&
        message.method !== acp.methods.agent.authenticate
      ) {
        // oxlint-disable-next-line no-await-in-loop -- Sign in before the single retry.
        const signedIn = await authenticate();
        if ("error" in signedIn) return signedIn;
        continue;
      }
      return response;
    }
    if (!response) throw remoteLostError("retry failed");
    return response;
  }

  async function forwardRequest(message: acp.AnyRequest): Promise<void> {
    let response: acp.AnyResponse;
    try {
      response = await callWithRecovery(message);
    } catch (error) {
      const requestError =
        error instanceof acp.RequestError
          ? error
          : acp.RequestError.internalError(
              undefined,
              error instanceof Error ? error.message : String(error),
            );
      response = errorResponse(message.id, requestError);
    }
    if (
      message.method === acp.methods.agent.authenticate &&
      "result" in response &&
      remote
    ) {
      await options.store
        .renew(options.url, remote.connectionId)
        .catch(() => undefined);
    }
    sendToClient({ ...response, id: message.id });
  }

  async function initialize(message: acp.AnyRequest): Promise<void> {
    const params = objectSchema.safeParse(message.params);
    if (params.success) clientInitializeParams = params.data;
    clientHandlesUrlElicitation = urlElicitationCapabilitySchema.safeParse(
      clientInitializeParams,
    ).success;
    try {
      const target = await connect();
      sendToClient({
        jsonrpc: "2.0",
        id: message.id,
        result: target.initializeResult,
      });
    } catch (error) {
      sendToClient(
        errorResponse(
          message.id,
          error instanceof acp.RequestError
            ? error
            : acp.RequestError.internalError(
                undefined,
                error instanceof Error ? error.message : String(error),
              ),
        ),
      );
    }
  }

  async function forwardWithoutResponse(
    message: acp.AnyMessage,
    sessionId?: string,
  ): Promise<void> {
    const target = await connect();
    await post(target, message, sessionId);
  }

  function handleClientMessage(message: acp.AnyMessage): void {
    if (isRequest(message)) {
      if (message.method === acp.methods.agent.initialize) {
        void initialize(message);
        return;
      }
      void forwardRequest(message);
      return;
    }
    const sessionId = isNotification(message)
      ? sessionIdOf(message.params)
      : undefined;
    void forwardWithoutResponse(message, sessionId).catch((error: unknown) => {
      options.log(`Could not forward a client message: ${String(error)}`);
    });
  }

  const reader = options.client.readable.getReader();
  try {
    while (true) {
      // oxlint-disable-next-line no-await-in-loop -- Client messages are handled in arrival order.
      const next = await reader.read();
      if (next.done) break;
      handleClientMessage(next.value);
    }
  } finally {
    closed = true;
    reader.releaseLock();
    const target = remote;
    target?.abort.abort();
    if (target) {
      await options.store
        .release(options.url, target.connectionId)
        .catch(() => undefined);
    }
    await clientWrites;
    await writer.close().catch(() => undefined);
  }
}
