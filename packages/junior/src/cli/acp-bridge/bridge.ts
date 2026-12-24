import { randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import * as z from "zod";
import type {
  AcpConnectionStore,
  StoredAcpConnection,
} from "./connection-store";
import {
  ACP_ACCESS_MS,
  ACP_REFRESH_META,
  newCredential,
  credentialHash,
} from "../../api/acp/connection";
import { accessCookie, refreshConnection, revokeConnection } from "./refresh";
import { ACP_LOOPBACK_META, ACP_LOOPBACK_METHOD } from "../../api/acp/loopback";
import { desktopNotification, listenForAcpSignIn } from "./loopback";
import { supportsUrlElicitation } from "../../api/acp/schema";
import { sleep } from "../../api/acp/sleep";
import { signInLogLine, type AcpSignIn } from "./sign-in";

export const ACP_LOGOUT_METHOD = "_junior/acp/logout";
const CONNECTION_HEADER = "Acp-Connection-Id";
const SESSION_HEADER = "Acp-Session-Id";
const DEFAULT_AUTH_METHOD_ID = "junior";
const AUTH_REQUIRED_CODE = acp.RequestError.authRequired().code;
const SESSION_SETUP_METHODS = new Set<string>([
  acp.methods.agent.session.list,
  acp.methods.agent.session.load,
  acp.methods.agent.session.new,
  acp.methods.agent.session.resume,
]);
const REMOTE_EXPIRED = "AcpRemoteExpired";
const STREAM_IDLE_MS = 45_000;
const REFRESH_WINDOW_MS = 5 * 60 * 1000;
const refreshAcceptedSchema = z.object({
  _meta: z.object({ [ACP_REFRESH_META]: z.literal(true) }),
});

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
  stored: StoredAcpConnection;
  refreshing?: Promise<void> | undefined;
  refreshAfterMs: number;
  expired: boolean;
  lost: boolean;
  streams: Map<string, Promise<void>>;
};

export type AcpBridge = {
  attach(client: acp.Stream): Promise<void>;
  clientCount(): number;
  close(): void;
};

type Client = {
  desktop: boolean;
  handlesUrlElicitation: boolean;
  send: (message: acp.AnyMessage) => void;
};

type Origin = { client: Client; id: acp.JsonRpcId };

type Pending = {
  origin: Origin | Origin[];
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
const forwardedElicitationSchema = z.looseObject({
  elicitationId: z.string(),
  requestId: jsonRpcIdSchema,
});
const elicitationIdSchema = z.object({ elicitationId: z.string() });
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

function withoutClientMcpServers(message: acp.AnyMessage): acp.AnyMessage {
  if (!("method" in message) || !message.method.startsWith("session/")) {
    return message;
  }
  const params = message.params;
  if (!params || typeof params !== "object" || !("mcpServers" in params)) {
    return message;
  }
  if (!Array.isArray(params.mcpServers)) {
    throw acp.RequestError.invalidParams({ field: "mcpServers" });
  }
  return { ...message, params: { ...params, mcpServers: [] } };
}

function sessionIdOf(params: unknown): string | undefined {
  const parsed = sessionParamsSchema.safeParse(params);
  return parsed.success ? parsed.data.sessionId : undefined;
}

function errorResponse(
  id: acp.JsonRpcId,
  error: acp.RequestError,
): acp.AnyResponse {
  return { jsonrpc: "2.0", id, error: error.toErrorResponse() };
}

function remoteLostError(target: Remote, reason: string): Error {
  const error = new Error(`The remote ACP connection closed: ${reason}`);
  if (target.expired) error.name = REMOTE_EXPIRED;
  return error;
}

function isRemoteExpired(error: unknown): boolean {
  return error instanceof Error && error.name === REMOTE_EXPIRED;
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

async function* readSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<acp.AnyMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let idle: NodeJS.Timeout | undefined;
  try {
    while (true) {
      idle = setTimeout(
        () => void reader.cancel().catch(() => undefined),
        STREAM_IDLE_MS,
      );
      // oxlint-disable-next-line no-await-in-loop -- SSE events arrive in order on one stream.
      const chunk = await reader.read();
      clearTimeout(idle);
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
    clearTimeout(idle);
    reader.releaseLock();
  }
}

export function createAcpBridge(options: AcpBridgeOptions): AcpBridge {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const retry = options.streamRetry ?? { delayMs: 500, maxWaitMs: 90_000 };
  const idPrefix = `bridge-${randomUUID().slice(0, 8)}`;
  const pending = new Map<acp.JsonRpcId, Pending>();
  const lastSends = new Map<string, Promise<void>>();
  const clients = new Set<Client>();
  const sessionOwners = new Map<string, Client>();
  const elicitationOwners = new Map<
    string,
    {
      answered: boolean;
      client: Client;
      message: acp.AnyRequest;
      requestId?: acp.JsonRpcId;
      target: Remote;
    }
  >();
  let nextId = 0;
  let posts = Promise.resolve();
  let remote: Remote | undefined;
  let connecting: Promise<Remote> | undefined;
  let signingOut: Promise<void> | undefined;
  let authenticating:
    | { waiters: Origin[]; response: Promise<acp.AnyResponse> }
    | undefined;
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

  function loseRemote(target: Remote, reason: string, expired = false): void {
    if (target.lost) return;
    target.lost = true;
    target.expired = expired;
    target.abort.abort();
    if (remote === target) remote = undefined;
    options.log(`ACP connection lost: ${reason}`);
    if (expired) {
      void options.store
        .remove(target.stored.connectionId)
        .catch((error: unknown) => {
          options.log(
            `Could not remove the stored connection: ${String(error)}`,
          );
        });
    }
    resolvePending(
      (entry) => entry.remote === target,
      `The remote ACP connection closed: ${reason}`,
    );
  }

  async function revokeSignIn(): Promise<void> {
    const target = remote ?? (await connecting?.catch(() => undefined));
    const stored = target?.stored ?? (await options.store.load());
    if (stored) {
      await revokeConnection(options.url, stored, fetchImpl);
      if (target) loseRemote(target, "Signed out");
      await options.store.remove(stored.connectionId);
    }
  }

  async function logout(id: acp.JsonRpcId): Promise<acp.AnyResponse> {
    signingOut ??= revokeSignIn().finally(() => {
      signingOut = undefined;
    });
    await signingOut;
    return { jsonrpc: "2.0", id, result: {} };
  }

  async function saveCredentials(target: Remote, stored: StoredAcpConnection) {
    if (target.lost) throw remoteLostError(target, "connection closed");
    target.stored = stored;
    target.refreshAfterMs = Math.min(
      stored.expiresAtMs,
      Date.now() + ACP_ACCESS_MS - REFRESH_WINDOW_MS,
    );
    try {
      await options.store.save(stored);
    } catch (error) {
      loseRemote(target, "Could not save ACP credentials");
      throw error;
    }
  }

  async function refresh(target: Remote) {
    target.refreshing ??= refreshConnection(
      options.url,
      target.stored,
      fetchImpl,
      target.abort.signal,
    )
      .then(async (rotated) => {
        if (!rotated) {
          loseRemote(target, "Sign-in expired", true);
          throw remoteLostError(target, "Sign-in expired");
        }
        await saveCredentials(target, rotated);
      })
      .finally(() => {
        target.refreshing = undefined;
      });
    await target.refreshing;
  }

  async function sendHttp(
    target: Remote,
    sessionId: string | undefined,
    body?: string,
  ) {
    const send = () => {
      const headers = new Headers(
        body
          ? { "Content-Type": "application/json" }
          : { Accept: "text/event-stream" },
      );
      headers.set(CONNECTION_HEADER, target.stored.connectionId);
      headers.set("Cookie", target.stored.cookie);
      if (sessionId) headers.set(SESSION_HEADER, sessionId);
      return fetchImpl(options.url, {
        ...(body ? { method: "POST", body } : { method: "GET" }),
        redirect: "error",
        headers,
        signal: target.abort.signal,
      });
    };
    const stored = target.stored;
    if (stored.refreshToken && target.refreshAfterMs <= Date.now()) {
      await refresh(target);
      return await send();
    }
    const response = await send();
    if (response.status !== 401 || !stored.refreshToken) return response;
    await response.body?.cancel();
    if (stored === target.stored) await refresh(target);
    return await send();
  }

  async function post(
    target: Remote,
    message: acp.AnyMessage,
    sessionId?: string,
  ): Promise<void> {
    const run = posts.then(async () => {
      if (target.lost) throw remoteLostError(target, "connection closed");
      const response = await sendHttp(
        target,
        sessionId,
        JSON.stringify(withoutClientMcpServers(message)),
      );
      if (response.status === 401 || response.status === 404) {
        await response.body?.cancel();
        loseRemote(target, `HTTP ${response.status}`, true);
        throw remoteLostError(target, `HTTP ${response.status}`);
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

  function signInInBrowser(target: Remote, message: acp.AnyRequest): void {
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

  function handleSessionElicitation(
    target: Remote,
    message: acp.AnyRequest,
  ): void {
    const parsed = elicitationIdSchema.safeParse(message.params);
    const owner = ownerOf(message);
    if (!parsed.success || !owner) return;
    if (!owner.handlesUrlElicitation) {
      signInInBrowser(target, message);
      return;
    }
    elicitationOwners.set(parsed.data.elicitationId, {
      answered: false,
      client: owner,
      message,
      target,
    });
    owner.send(message);
    const request = urlElicitationSchema.safeParse(message.params);
    if (request.success) options.log(signInLogLine(request.data));
  }

  function handleElicitation(target: Remote, message: acp.AnyRequest): void {
    const parsed = forwardedElicitationSchema.safeParse(message.params);
    if (!parsed.success) {
      handleSessionElicitation(target, message);
      return;
    }
    const entry = pending.get(parsed.data.requestId);
    if (!entry || entry.remote !== target) return;
    const candidates = Array.isArray(entry.origin)
      ? entry.origin
      : [entry.origin];
    const attached = candidates.filter(({ client }) => clients.has(client));
    if (!attached.length) return;
    const owner = attached.find(({ client }) => client.handlesUrlElicitation);
    if (owner) {
      elicitationOwners.set(parsed.data.elicitationId, {
        answered: false,
        client: owner.client,
        message,
        requestId: parsed.data.requestId,
        target,
      });
      owner.client.send({
        ...message,
        params: { ...parsed.data, requestId: owner.id },
      });
      const request = urlElicitationSchema.safeParse(message.params);
      if (request.success) options.log(signInLogLine(request.data));
      return;
    }
    signInInBrowser(target, message);
  }

  function ownerOf(message: acp.AnyRequest | acp.AnyNotification) {
    const sessionId = sessionIdOf(message.params);
    return sessionId ? sessionOwners.get(sessionId) : undefined;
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
        const parsed = elicitationIdSchema.safeParse(message.params);
        if (!parsed.success) return;
        const owner = elicitationOwners.get(parsed.data.elicitationId);
        elicitationOwners.delete(parsed.data.elicitationId);
        owner?.client.send(message);
        return;
      }
      if (sessionIdOf(message.params)) {
        ownerOf(message)?.send(message);
        return;
      }
      for (const client of clients) client.send(message);
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    entry.resolve(message);
  }

  function hasPending(target: Remote, sessionId: string | undefined) {
    return [...pending.values()].some(
      (entry) => entry.remote === target && entry.sessionId === sessionId,
    );
  }

  async function backOff(target: Remote, attempt: number): Promise<void> {
    await sleep(
      retry.delayMs * Math.min(2 ** attempt, 16),
      target.abort.signal,
    ).catch(() => undefined);
  }

  async function openOnce(
    target: Remote,
    sessionId?: string,
  ): Promise<ReadableStream<Uint8Array>> {
    const startedAt = Date.now();
    /* oxlint-disable no-await-in-loop -- Retry one stream at a time. */
    for (let attempt = 0; ; attempt += 1) {
      const response = await sendHttp(target, sessionId).catch(
        (error: unknown) => {
          if (target.lost) throw error;
          return undefined;
        },
      );
      if (!target.lost && !closed && response?.ok && response.body) {
        return response.body;
      }
      await response?.body?.cancel().catch(() => undefined);
      const status = response?.status;
      if (target.lost || closed) {
        throw remoteLostError(target, "stream did not open");
      }
      if (status === 401 || status === 404) {
        loseRemote(target, `HTTP ${status}`, true);
        throw remoteLostError(target, "stream did not open");
      }
      if (
        status !== undefined &&
        status < 500 &&
        status !== 409 &&
        status !== 429 &&
        !response?.ok
      ) {
        const rejected = `The ACP stream returned HTTP ${status}`;
        resolvePending(
          (entry) => entry.remote === target && entry.sessionId === sessionId,
          rejected,
        );
        throw new Error(rejected);
      }
      if (Date.now() - startedAt > retry.maxWaitMs) {
        loseRemote(target, `stream unavailable (HTTP ${status ?? "error"})`);
        throw remoteLostError(target, "stream did not open");
      }
      if (attempt === 0) {
        options.log(`ACP stream returned HTTP ${status ?? "error"}; retrying`);
      }
      await backOff(target, attempt);
    }
    /* oxlint-enable no-await-in-loop */
  }

  async function readStreams(
    target: Remote,
    sessionId: string | undefined,
    first: ReadableStream<Uint8Array>,
    entry: Promise<void>,
  ): Promise<void> {
    const key = sessionId ?? "";
    let body = first;
    let quietEnds = 0;
    try {
      /* oxlint-disable no-await-in-loop -- Reconnect one stream at a time. */
      while (true) {
        let received = false;
        try {
          for await (const message of readSse(body)) {
            received = true;
            handleServerMessage(target, message);
          }
        } catch {}
        if (target.lost || closed || !hasPending(target, sessionId)) return;
        quietEnds = received ? 0 : quietEnds + 1;
        options.log("ACP stream ended; reconnecting");
        await backOff(target, quietEnds);
        body = await openOnce(target, sessionId);
      }
      /* oxlint-enable no-await-in-loop */
    } finally {
      if (target.streams.get(key) === entry) target.streams.delete(key);
    }
  }

  async function ensureStream(target: Remote, sessionId?: string) {
    const key = sessionId ?? "";
    let ready = target.streams.get(key);
    if (!ready) {
      const opened = openOnce(target, sessionId);
      const entry = opened.then(() => undefined);
      ready = entry;
      target.streams.set(key, entry);
      opened.then(
        (body) => {
          readStreams(target, sessionId, body, entry).catch(() => undefined);
        },
        () => {
          if (target.streams.get(key) === entry) target.streams.delete(key);
        },
      );
    }
    await ready;
  }

  function createRemote(stored: StoredAcpConnection): Remote {
    return {
      abort: new AbortController(),
      stored,
      refreshAfterMs: stored.expiresAtMs - REFRESH_WINDOW_MS,
      expired: false,
      lost: false,
      streams: new Map(),
    };
  }

  async function initializeFreshRemote(): Promise<Remote> {
    const response = await fetchImpl(options.url, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: `${idPrefix}-initialize`,
        method: acp.methods.agent.initialize,
        params: {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { elicitation: { url: {} } },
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
      ...accessCookie(response),
      initializeResult: body.result,
    };
    const target = createRemote(stored);
    await ensureStream(target);
    await options.store.save(stored);
    return target;
  }

  async function initializeRemote(): Promise<Remote> {
    const stored = await options.store.load();
    if (stored) {
      const target = createRemote(stored);
      try {
        await ensureStream(target);
        return target;
      } catch (error) {
        if (!target.expired) throw error;
      }
    }
    return await initializeFreshRemote();
  }

  async function connect(): Promise<Remote> {
    if (signingOut) throw new Error("ACP is signing out");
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
    target: Remote,
    message: Omit<acp.AnyRequest, "id">,
    origin: Origin | Origin[],
  ): Promise<acp.AnyResponse> {
    nextId += 1;
    const id = `${idPrefix}-${nextId}`;
    const sessionId = sessionIdOf(message.params);
    const response = new Promise<acp.AnyResponse>((resolve) => {
      pending.set(id, { remote: target, resolve, origin, sessionId });
    });
    const sent = (async () => {
      await ensureStream(target, sessionId);
      await post(target, { ...message, id }, sessionId);
    })();
    lastSends.set(sessionId ?? "", sent);
    try {
      await sent;
    } catch (error) {
      pending.delete(id);
      throw error;
    }
    return await response;
  }

  async function signIn(
    target: Remote,
    waiters: Origin[],
  ): Promise<acp.AnyResponse> {
    const listener = waiters[0]?.client.desktop
      ? await listenForAcpSignIn(async (proof) => {
          await post(target, {
            jsonrpc: "2.0",
            method: ACP_LOOPBACK_METHOD,
            params: proof,
          });
        }).catch(() => {
          options.log(
            "Local sign-in port unavailable. Use the verification code.",
          );
          return undefined;
        })
      : undefined;
    try {
      const refreshToken = newCredential();
      const meta: Record<string, unknown> = {
        [ACP_REFRESH_META]: credentialHash(refreshToken),
      };
      if (listener) meta[ACP_LOOPBACK_META] = listener.params;
      const result = await call(
        target,
        {
          jsonrpc: "2.0",
          method: acp.methods.agent.authenticate,
          params: {
            methodId: authMethodId(target.stored.initializeResult),
            _meta: meta,
          } satisfies acp.AuthenticateRequest,
        },
        waiters,
      );
      if (
        "result" in result &&
        refreshAcceptedSchema.safeParse(result.result).success
      ) {
        await saveCredentials(target, {
          ...target.stored,
          refreshToken,
          expiresAtMs: Date.now() + ACP_ACCESS_MS,
        });
        return { jsonrpc: "2.0", id: result.id, result: {} };
      }
      return result;
    } finally {
      listener?.close();
    }
  }

  async function authenticate(origin: Origin): Promise<acp.AnyResponse> {
    if (authenticating?.waiters.some(({ client }) => clients.has(client))) {
      authenticating.waiters.push(origin);
      return await authenticating.response;
    }
    const waiters = [origin];
    const response = connect().then((target) => signIn(target, waiters));
    authenticating = { waiters, response };
    try {
      return await response;
    } finally {
      if (authenticating?.response === response) authenticating = undefined;
    }
  }

  async function callWithRecovery(
    client: Client,
    message: acp.AnyRequest,
  ): Promise<acp.AnyResponse> {
    const origin = { client, id: message.id };
    const send = async () =>
      message.method === acp.methods.agent.authenticate
        ? await authenticate(origin)
        : await call(await connect(), message, origin);
    const response = await send().catch(async (error: unknown) => {
      if (!isRemoteExpired(error)) throw error;
      return await send();
    });
    if (
      !isAuthRequired(response) ||
      message.method === acp.methods.agent.authenticate
    )
      return response;
    if (
      client.handlesUrlElicitation &&
      SESSION_SETUP_METHODS.has(message.method)
    )
      return response;
    const signedIn = await authenticate(origin);
    return "error" in signedIn ? signedIn : await send();
  }

  async function forwardRequest(
    client: Client,
    message: acp.AnyRequest,
  ): Promise<void> {
    const sessionId = sessionIdOf(message.params);
    if (sessionId && message.method !== acp.methods.agent.session.setTitle) {
      sessionOwners.set(sessionId, client);
    }
    let response: acp.AnyResponse;
    try {
      response =
        message.method === ACP_LOGOUT_METHOD
          ? await logout(message.id)
          : await callWithRecovery(client, message);
    } catch (error) {
      response = errorResponse(message.id, toRequestError(error));
    }
    const created = sessionResultSchema.safeParse(response);
    if (created.success) {
      sessionOwners.set(created.data.result.sessionId, client);
    }
    client.send({ ...response, id: message.id });
  }

  async function initialize(
    client: Client,
    message: acp.AnyRequest,
  ): Promise<void> {
    client.handlesUrlElicitation = supportsUrlElicitation(message.params);
    try {
      const cached =
        remote?.stored.initializeResult ??
        (await options.store.load())?.initializeResult;
      const result = cached ?? (await connect()).stored.initializeResult;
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
    await lastSends.get(sessionId ?? "")?.catch(() => undefined);
    await post(target, message, sessionId);
  }

  function handleClientMessage(client: Client, message: acp.AnyMessage): void {
    if (
      "method" in message &&
      message.method === desktopNotification.method &&
      !("id" in message)
    ) {
      client.desktop = true;
      return;
    }
    if (isRequest(message)) {
      if (message.method === acp.methods.agent.initialize) {
        void initialize(client, message);
        return;
      }
      void forwardRequest(client, message);
      return;
    }
    if (!("method" in message)) {
      for (const owner of elicitationOwners.values()) {
        if (owner.client === client && owner.message.id === message.id) {
          owner.answered = true;
        }
      }
    }
    void forwardWithoutResponse(message).catch((error: unknown) => {
      options.log(`Could not forward a client message: ${String(error)}`);
    });
  }

  function detach(client: Client): void {
    clients.delete(client);
    resolvePending(
      (entry) => !Array.isArray(entry.origin) && entry.origin.client === client,
      "The ACP client disconnected",
    );
    for (const [key, owner] of sessionOwners) {
      if (owner === client) sessionOwners.delete(key);
    }
    for (const [key, owner] of elicitationOwners) {
      if (owner.client !== client) continue;
      elicitationOwners.delete(key);
      if (
        !owner.answered &&
        owner.requestId !== undefined &&
        pending.has(owner.requestId)
      ) {
        handleElicitation(owner.target, owner.message);
      }
    }
  }

  async function attach(stream: acp.Stream): Promise<void> {
    const writer = stream.writable.getWriter();
    let writes = Promise.resolve();
    const client: Client = {
      desktop: false,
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
      if (remote) loseRemote(remote, "Bridge closed");
    },
  };
}
