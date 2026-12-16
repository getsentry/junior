import { createHash, randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import { userSchema, type User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AcpErrorContext, ReportAcpError } from "./errors";
import type { AcpThreads } from "./threads";
import { acpInboundMessageSchema } from "./schema";
import { sleep } from "./sleep";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";
import type { AcpLock, AcpState } from "./state";

export const ACP_STATE_TTL_MS = 24 * 60 * 60 * 1000;
const ACP_SSE_LEASE_TTL_MS = 60_000;
const ACP_SSE_LEASE_RENEW_INTERVAL_MS = 20_000;
const EVENT_POLL_INTERVAL_MS = 100;
const LOCK_WAIT_MS = 5_000;
const MAX_STREAM_ITEMS = 1_024;
const MUTATION_LOCK_OPTIONS = {
  keepAlive: true,
  ttlMs: MUTATION_LOCK_TTL_MS,
  waitMs: LOCK_WAIT_MS,
} as const;
const SSE_KEEP_ALIVE_MS = 15_000;
const SSE_MAINTENANCE_INTERVAL_MS = 1_000;

const jsonRpcIdSchema = z.union([z.string(), z.number().finite(), z.null()]);

const acpConnectionSchema = z
  .object({
    credentialHash: z.string().length(64),
    nonce: z.string().min(1),
    user: userSchema.optional(),
  })
  .strict();

const acpStreamRouteSchema = z
  .object({
    connectionId: z.string().min(1),
    sessionId: z.string().min(1).optional(),
  })
  .strict();

const acpPromptStreamOutputSchema = z
  .object({
    afterSeq: z.number().int().nonnegative(),
    kind: z.literal("prompt"),
    messageId: z.string().min(1),
    requestId: jsonRpcIdSchema,
    turnId: z.string().min(1),
  })
  .strict();

const acpStreamOutputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("message"),
      message: acpInboundMessageSchema,
    })
    .strict(),
  z.object({ kind: z.literal("replay") }).strict(),
  acpPromptStreamOutputSchema,
]);

const storedAcpStreamItemSchema = z
  .object({
    id: z.string().min(1),
    output: acpStreamOutputSchema,
  })
  .strict();

const acpRequestReceiptSchema = z
  .object({
    deliveryKey: z.string().min(1).optional(),
    outputs: z.array(acpStreamOutputSchema),
    sessionId: z.string().min(1).optional(),
  })
  .strict();

const acpStreamCursorSchema = z
  .object({
    itemId: z.string().min(1),
    promptAfterSeq: z.number().int().nonnegative().optional(),
  })
  .strict();

export type AcpConnection = z.output<typeof acpConnectionSchema>;
export type AcpStreamRoute = z.output<typeof acpStreamRouteSchema>;

export type AcpPromptStreamOutput = z.output<
  typeof acpPromptStreamOutputSchema
>;
type AcpStreamOutput = z.output<typeof acpStreamOutputSchema>;
type StoredAcpStreamItem = z.output<typeof storedAcpStreamItemSchema>;
type AcpStreamCursor = z.output<typeof acpStreamCursorSchema>;
export type AcpRequestReceipt = z.output<typeof acpRequestReceiptSchema>;

function stableHex(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function connectionKey(connectionId: string): string {
  return `junior:acp:v1:connection:${connectionId}`;
}

function receiptKey(connectionId: string, requestKey: string): string {
  return `${connectionKey(connectionId)}:request:${requestKey}`;
}

function receiptLockKey(connectionId: string, requestKey: string): string {
  return `${receiptKey(connectionId, requestKey)}:lock`;
}

function connectionLockKey(connectionId: string): string {
  return `${connectionKey(connectionId)}:lock`;
}

function streamKey(route: AcpStreamRoute): string {
  const suffix = route.sessionId
    ? `session:${stableHex(route.sessionId)}`
    : "connection";
  return `${connectionKey(route.connectionId)}:stream:${suffix}`;
}

function streamListKey(route: AcpStreamRoute): string {
  return `${streamKey(route)}:items`;
}

function streamCursorKey(route: AcpStreamRoute): string {
  return `${streamKey(route)}:cursor`;
}

function streamLockKey(route: AcpStreamRoute): string {
  return `${streamKey(route)}:subscriber`;
}

function streamAppendLockKey(route: AcpStreamRoute): string {
  return `${streamKey(route)}:append`;
}

function requestStreamItemId(requestKey: string, index: number): string {
  return `acp-item:${stableHex(`${requestKey}:${index}`)}`;
}

function parseStreamItem(value: unknown): StoredAcpStreamItem {
  return storedAcpStreamItemSchema.parse(value);
}

function parseReceipt(value: unknown): AcpRequestReceipt {
  return acpRequestReceiptSchema.parse(value);
}

async function readStreamItems(
  state: AcpState,
  route: AcpStreamRoute,
): Promise<StoredAcpStreamItem[]> {
  return (await state.getList(streamListKey(route))).map(parseStreamItem);
}

async function readStreamCursor(
  state: AcpState,
  route: AcpStreamRoute,
): Promise<AcpStreamCursor | undefined> {
  const value = await state.get(streamCursorKey(route));
  return value === null || value === undefined
    ? undefined
    : acpStreamCursorSchema.parse(value);
}

async function writeStreamCursor(
  state: AcpState,
  route: AcpStreamRoute,
  cursor: AcpStreamCursor,
): Promise<void> {
  await state.set(
    streamCursorKey(route),
    acpStreamCursorSchema.parse(cursor),
    ACP_STATE_TTL_MS,
  );
}

async function connectionIsLive(
  state: AcpState,
  connectionId: string,
): Promise<boolean> {
  return Boolean(await readAcpConnection(state, connectionId));
}

export async function createAcpConnection(
  state: AcpState,
  credentialHash: string,
): Promise<{ connection: AcpConnection; connectionId: string }> {
  const connectionId = randomUUID();
  const connection = acpConnectionSchema.parse({
    credentialHash,
    nonce: randomUUID(),
  });
  await state.set(connectionKey(connectionId), connection, ACP_STATE_TTL_MS);
  return { connection, connectionId };
}

export async function readAcpConnection(
  state: AcpState,
  connectionId: string,
): Promise<AcpConnection | undefined> {
  const value = await state.get(connectionKey(connectionId));
  return value === null || value === undefined
    ? undefined
    : acpConnectionSchema.parse(value);
}

export async function deleteAcpConnection(
  state: AcpState,
  connectionId: string,
): Promise<void> {
  const result = await withLock(
    state,
    connectionLockKey(connectionId),
    async (lock) => {
      await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
      await state.delete(connectionKey(connectionId));
      await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
      await state.delete(streamCursorKey({ connectionId }));
    },
    MUTATION_LOCK_OPTIONS,
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP connection control");
  }
}

export async function bindAcpConnectionUser(args: {
  connectionId: string;
  credentialHash: string;
  state: AcpState;
  user: User;
}): Promise<"completed" | "conflict" | "expired"> {
  const result = await withLock(
    args.state,
    connectionLockKey(args.connectionId),
    async (lock) => {
      const connection = await readAcpConnection(args.state, args.connectionId);
      if (!connection || connection.credentialHash !== args.credentialHash) {
        return "expired" as const;
      }
      if (connection.user && connection.user.id !== args.user.id) {
        return "conflict" as const;
      }
      await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
      await args.state.set(
        connectionKey(args.connectionId),
        acpConnectionSchema.parse({ ...connection, user: args.user }),
        ACP_STATE_TTL_MS,
      );
      return "completed" as const;
    },
    MUTATION_LOCK_OPTIONS,
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP connection control");
  }
  return result.value;
}

interface PreparedStreamAppend {
  existingIds: Set<string>;
  retainedIds: Set<string>;
}

async function prepareStreamAppend(args: {
  ids: readonly string[];
  lock: AcpLock;
  route: AcpStreamRoute;
  state: AcpState;
}): Promise<PreparedStreamAppend> {
  const existing = await readStreamItems(args.state, args.route);
  const cursor = await readStreamCursor(args.state, args.route);
  const cursorIndex = cursor
    ? existing.findIndex((item) => item.id === cursor.itemId)
    : -1;
  const pending = existing.slice(cursorIndex >= 0 ? cursorIndex + 1 : 0);
  const presentIds = new Set<string>();
  const pendingIds = new Set<string>();
  for (const id of args.ids) {
    const matches = (item: StoredAcpStreamItem): boolean =>
      item.id === id || item.id.startsWith(`${id}:delivery:`);
    if (existing.some(matches)) presentIds.add(id);
    if (pending.some(matches)) pendingIds.add(id);
  }
  const retainedIds = pendingIds.size === 0 ? new Set<string>() : presentIds;
  const missingCount = args.ids.length - retainedIds.size;
  if (missingCount > MAX_STREAM_ITEMS) throw new AcpStreamFullError();
  if (
    missingCount === 0 ||
    existing.length + missingCount <= MAX_STREAM_ITEMS
  ) {
    return {
      existingIds: new Set(existing.map((item) => item.id)),
      retainedIds,
    };
  }

  if (existing.length === 0 || cursorIndex !== existing.length - 1) {
    throw new AcpStreamFullError();
  }
  await fenceLock(args.state, args.lock, MUTATION_LOCK_TTL_MS);
  await args.state.delete(streamListKey(args.route));
  await args.state.delete(streamCursorKey(args.route));
  return { existingIds: new Set(), retainedIds: new Set() };
}

async function appendStreamOutputWithLock(args: {
  existingIds: Set<string>;
  id: string;
  lock: AcpLock;
  output: AcpStreamOutput;
  route: AcpStreamRoute;
  state: AcpState;
}): Promise<void> {
  const route = acpStreamRouteSchema.parse(args.route);
  const output = acpStreamOutputSchema.parse(args.output);
  let id = args.id;
  for (let delivery = 1; args.existingIds.has(id); delivery += 1) {
    id = `${args.id}:delivery:${delivery}`;
  }
  await fenceLock(args.state, args.lock, MUTATION_LOCK_TTL_MS);
  if (output.kind !== "message" && !route.sessionId) {
    throw new Error(`ACP ${output.kind} output requires a session stream`);
  }
  await args.state.appendToList(
    streamListKey(route),
    { id, output } satisfies StoredAcpStreamItem,
    { ttlMs: ACP_STATE_TTL_MS },
  );
  args.existingIds.add(id);
}

class AcpStreamReplacedError extends Error {
  constructor() {
    super("ACP SSE stream was replaced");
    this.name = "AcpStreamReplacedError";
  }
}

class AcpStreamFullError extends Error {
  constructor() {
    super("ACP stream has too much undelivered output");
    this.name = "AcpStreamFullError";
  }
}

type EmitAcpMessage = (
  message: acp.AnyMessage,
  eventId: string,
) => Promise<boolean>;

const STREAM_START_EVENT_ID = "start";

function eventIdOf(cursor: AcpStreamCursor | undefined): string {
  if (!cursor) return STREAM_START_EVENT_ID;
  return cursor.promptAfterSeq === undefined
    ? cursor.itemId
    : `${cursor.itemId}#${cursor.promptAfterSeq}`;
}

function cursorFromEventId(
  eventId: string,
  items: readonly StoredAcpStreamItem[],
): { cursor: AcpStreamCursor | undefined } | undefined {
  if (eventId === STREAM_START_EVENT_ID) return { cursor: undefined };
  const match = /^(.+?)(?:#(\d+))?$/.exec(eventId);
  const itemId = match?.[1];
  if (!itemId || !items.some((item) => item.id === itemId)) return undefined;
  const cursor: AcpStreamCursor = { itemId };
  if (match[2] !== undefined) cursor.promptAfterSeq = Number(match[2]);
  return { cursor };
}

async function streamSessionReplay(args: {
  conversations: AcpThreads;
  emit: (message: acp.AnyMessage) => Promise<boolean>;
  sessionId: string;
  signal: AbortSignal;
}): Promise<boolean> {
  const messages = await args.conversations.readMessages(args.sessionId);
  for (const message of messages) {
    if (args.signal.aborted) return false;
    // oxlint-disable-next-line no-await-in-loop -- Stream messages in order.
    const emitted = await args.emit({
      jsonrpc: "2.0",
      method: acp.methods.client.session.update,
      params: {
        sessionId: args.sessionId,
        update: {
          sessionUpdate:
            message.role === "user"
              ? "user_message_chunk"
              : "agent_message_chunk",
          content: { type: "text", text: message.text },
          messageId: message.id,
        },
      },
    });
    if (!emitted) return false;
  }
  return true;
}

async function queueReceipt(args: {
  connectionId: string;
  receipt: AcpRequestReceipt;
  requestKey: string;
  state: AcpState;
  stream?: { lock: AcpLock; route: AcpStreamRoute };
}): Promise<void> {
  const receipt = parseReceipt(args.receipt);
  const deliveryKey = receipt.deliveryKey ?? args.requestKey;
  const route: AcpStreamRoute = { connectionId: args.connectionId };
  if (receipt.sessionId) route.sessionId = receipt.sessionId;
  const ids = receipt.outputs.map((_, index) =>
    requestStreamItemId(deliveryKey, index),
  );
  const appendAll = async (lock: AcpLock): Promise<void> => {
    const prepared = await prepareStreamAppend({
      ids,
      lock,
      route,
      state: args.state,
    });
    for (const [index, output] of receipt.outputs.entries()) {
      const id = ids[index];
      if (!id || prepared.retainedIds.has(id)) continue;
      // oxlint-disable-next-line no-await-in-loop -- Append outputs in stream order.
      await appendStreamOutputWithLock({
        existingIds: prepared.existingIds,
        id,
        lock,
        output,
        route,
        state: args.state,
      });
    }
  };
  if (args.stream) {
    if (streamAppendLockKey(args.stream.route) !== streamAppendLockKey(route)) {
      throw new Error("Reserved ACP output changed streams");
    }
    await appendAll(args.stream.lock);
    return;
  }
  const result = await withLock(
    args.state,
    streamAppendLockKey(route),
    appendAll,
    MUTATION_LOCK_OPTIONS,
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP stream append control");
  }
}

export async function completeAcpRequest(args: {
  connectionId: string;
  receipt: AcpRequestReceipt;
  requestKey: string;
  state: AcpState;
}): Promise<"completed" | "expired" | "full"> {
  try {
    const result = await withLock(
      args.state,
      receiptLockKey(args.connectionId, args.requestKey),
      async (lock) => {
        if (!(await readAcpConnection(args.state, args.connectionId))) {
          return "expired" as const;
        }
        const receipt = parseReceipt(args.receipt);
        await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
        await args.state.set(
          receiptKey(args.connectionId, args.requestKey),
          receipt,
          ACP_STATE_TTL_MS,
        );
        await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
        await queueReceipt({
          connectionId: args.connectionId,
          receipt,
          requestKey: args.requestKey,
          state: args.state,
        });
        return "completed" as const;
      },
      MUTATION_LOCK_OPTIONS,
    );
    if (!result.acquired) {
      throw new Error("Timed out acquiring ACP request completion control");
    }
    return result.value;
  } catch (error) {
    if (error instanceof AcpStreamFullError) return "full";
    throw error;
  }
}

export async function acceptAcpRequest(args: {
  connectionId: string;
  createReceipt: () => Promise<AcpRequestReceipt>;
  reserveRoute?: AcpStreamRoute;
  requestKey: string;
  state: AcpState;
}): Promise<"accepted" | "busy" | "expired" | "full"> {
  try {
    const result = await withLock(
      args.state,
      receiptLockKey(args.connectionId, args.requestKey),
      async (lock) => {
        if (!(await readAcpConnection(args.state, args.connectionId))) {
          return "expired" as const;
        }
        const stored = await args.state.get(
          receiptKey(args.connectionId, args.requestKey),
        );
        const receipt =
          stored === null || stored === undefined
            ? undefined
            : parseReceipt(stored);
        if (!receipt) {
          const createAndQueue = async (stream?: {
            lock: AcpLock;
            route: AcpStreamRoute;
          }) => {
            const created = parseReceipt(await args.createReceipt());
            await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
            await args.state.set(
              receiptKey(args.connectionId, args.requestKey),
              created,
              ACP_STATE_TTL_MS,
            );
            await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
            const queue: Parameters<typeof queueReceipt>[0] = {
              connectionId: args.connectionId,
              receipt: created,
              requestKey: args.requestKey,
              state: args.state,
            };
            if (stream) queue.stream = stream;
            await queueReceipt(queue);
          };
          if (!args.reserveRoute) {
            if (!(await readAcpConnection(args.state, args.connectionId))) {
              return "expired" as const;
            }
            await createAndQueue();
            return "accepted" as const;
          }
          const route = acpStreamRouteSchema.parse(args.reserveRoute);
          const stream = await withLock(
            args.state,
            streamAppendLockKey(route),
            async (streamLock) => {
              await prepareStreamAppend({
                ids: [requestStreamItemId(args.requestKey, 0)],
                lock: streamLock,
                route,
                state: args.state,
              });
              if (!(await readAcpConnection(args.state, args.connectionId))) {
                return "expired" as const;
              }
              await createAndQueue({ lock: streamLock, route });
              return "accepted" as const;
            },
            MUTATION_LOCK_OPTIONS,
          );
          if (!stream.acquired) {
            throw new Error("Timed out acquiring ACP stream append control");
          }
          return stream.value;
        }
        await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
        await queueReceipt({
          connectionId: args.connectionId,
          receipt,
          requestKey: args.requestKey,
          state: args.state,
        });
        return "accepted" as const;
      },
      MUTATION_LOCK_OPTIONS,
    );
    return result.acquired ? result.value : "busy";
  } catch (error) {
    if (error instanceof AcpStreamFullError) return "full";
    throw error;
  }
}

function resultMessage(
  requestId: acp.JsonRpcId,
  result: unknown,
): acp.AnyResponse {
  return { jsonrpc: "2.0", id: requestId, result };
}

function errorMessage(
  requestId: acp.JsonRpcId,
  error: acp.RequestError,
): acp.AnyResponse {
  return {
    jsonrpc: "2.0",
    id: requestId,
    error: error.toErrorResponse(),
  };
}

async function streamPrompt(args: {
  afterSeq: number;
  conversations: AcpThreads;
  connectionId: string;
  emit: EmitAcpMessage;
  itemId: string;
  output: AcpPromptStreamOutput;
  saveProgress: (afterSeq: number) => Promise<void>;
  sessionId: string;
  signal: AbortSignal;
  state: AcpState;
}): Promise<boolean> {
  let cursor = args.afterSeq;
  const sentMessageIds = new Set<string>();

  /* oxlint-disable no-await-in-loop -- Poll the Turn, then stream its messages in order. */
  while (!args.signal.aborted) {
    if (!(await connectionIsLive(args.state, args.connectionId))) return false;
    const pageStart = cursor;
    const page = await args.conversations.readTurn({
      afterCursor: cursor,
      conversationId: args.sessionId,
      messageId: args.output.messageId,
      turnId: args.output.turnId,
    });
    cursor = page.cursor;
    if (page.messages.length === 0 && !page.terminal) {
      await sleep(EVENT_POLL_INTERVAL_MS, args.signal);
      continue;
    }

    const fresh = page.messages.filter(
      (message) => !sentMessageIds.has(message.id),
    );
    for (const [index, message] of fresh.entries()) {
      sentMessageIds.add(message.id);
      const afterSeq = index === fresh.length - 1 ? cursor : pageStart;
      if (
        !(await args.emit(
          {
            jsonrpc: "2.0",
            method: acp.methods.client.session.update,
            params: {
              sessionId: args.sessionId,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: message.text },
                messageId: message.id,
              },
            },
          },
          `${args.itemId}#${afterSeq}`,
        ))
      ) {
        return false;
      }
    }
    if (page.messages.length > 0) await args.saveProgress(cursor);
    if (page.terminal?.status === "completed") {
      return await args.emit(
        resultMessage(args.output.requestId, {
          stopReason:
            page.terminal.outcome === "cancelled" ? "cancelled" : "end_turn",
        } satisfies acp.PromptResponse),
        args.itemId,
      );
    }
    if (page.terminal?.status === "failed") {
      return await args.emit(
        errorMessage(
          args.output.requestId,
          acp.RequestError.internalError(
            { failureCode: page.terminal.failureCode },
            "Turn failed",
          ),
        ),
        args.itemId,
      );
    }
  }
  /* oxlint-enable no-await-in-loop */
  return false;
}

function serializeSseMessage(
  message: acp.AnyMessage,
  eventId: string,
): Uint8Array {
  return new TextEncoder().encode(
    `id: ${eventId}\ndata: ${JSON.stringify(message)}\n\n`,
  );
}

function serializeSseEventId(eventId: string): Uint8Array {
  return new TextEncoder().encode(`id: ${eventId}\n\n`);
}

function serializeSseKeepAlive(): Uint8Array {
  return new TextEncoder().encode(":\n\n");
}

async function takeOverStreamLock(
  state: AcpState,
  key: string,
): Promise<AcpLock | null> {
  const lock = await state.acquireLock(key, ACP_SSE_LEASE_TTL_MS);
  if (lock) return lock;
  await state.forceReleaseLock(key);
  return await state.acquireLock(key, ACP_SSE_LEASE_TTL_MS);
}

export async function openAcpSse(args: {
  conversations: AcpThreads;
  lastEventId?: string | undefined;
  maintain?: () => Promise<void>;
  onError?: ReportAcpError | undefined;
  requestSignal: AbortSignal;
  route: AcpStreamRoute;
  state: AcpState;
  userId?: string;
}): Promise<Response> {
  const route = acpStreamRouteSchema.parse(args.route);
  const lock = await takeOverStreamLock(args.state, streamLockKey(route));
  if (!lock) {
    return new Response("ACP SSE stream already connected", { status: 409 });
  }
  return new Response(createSseBody({ ...args, lock, route }), {
    status: 200,
    headers: {
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream",
    },
  });
}

function createSseBody(args: {
  conversations: AcpThreads;
  lastEventId?: string | undefined;
  lock: AcpLock;
  maintain?: () => Promise<void>;
  onError?: ReportAcpError | undefined;
  requestSignal: AbortSignal;
  route: AcpStreamRoute;
  state: AcpState;
  userId?: string;
}): ReadableStream<Uint8Array> {
  const abort = new AbortController();
  let cleaned = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let leaseExpiresAt = args.lock.expiresAt;
  let nextMaintenanceAtMs = 0;
  let retainingLease: Promise<void> | undefined;
  let closeBody: (() => void) | undefined;

  const correlation: AcpErrorContext = {
    connectionId: args.route.connectionId,
  };
  if (args.route.sessionId) correlation.conversationId = args.route.sessionId;
  if (args.userId) correlation.userId = args.userId;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    abort.abort();
    closeBody?.();
    if (keepAlive) clearInterval(keepAlive);
    if (heartbeat) clearInterval(heartbeat);
    args.requestSignal.removeEventListener("abort", onRequestAbort);
    try {
      await args.state.releaseLock(args.lock);
    } catch (error) {
      args.onError?.(error, "acp.sse.lock_cleanup.exception", correlation);
    }
  };
  const onRequestAbort = (): void => void cleanup();
  const retainLease = async (): Promise<void> => {
    if (retainingLease) return await retainingLease;
    retainingLease = (async () => {
      let extended: boolean;
      try {
        extended = await args.state.extendLock(args.lock, ACP_SSE_LEASE_TTL_MS);
      } catch (error) {
        if (Date.now() < leaseExpiresAt) return;
        throw new Error("ACP SSE stream lease could not be renewed", {
          cause: error,
        });
      }
      if (!extended) throw new AcpStreamReplacedError();
      leaseExpiresAt = Date.now() + ACP_SSE_LEASE_TTL_MS;
    })();
    try {
      await retainingLease;
    } finally {
      retainingLease = undefined;
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      let failureCaptured = false;
      closeBody = () => {
        try {
          controller.close();
        } catch {}
      };
      const fail = (error: unknown): void => {
        if (cleaned) return;
        if (error instanceof AcpStreamReplacedError) {
          void cleanup();
          return;
        }
        const failure =
          error instanceof Error
            ? error
            : new Error("ACP SSE stream failed", { cause: error });
        if (!failureCaptured) {
          failureCaptured = true;
          args.onError?.(failure, "acp.sse.exception", correlation);
        }
        abort.abort(failure);
        try {
          controller.error(failure);
        } catch {}
        void cleanup();
      };

      args.requestSignal.addEventListener("abort", onRequestAbort, {
        once: true,
      });
      if (args.requestSignal.aborted) {
        void cleanup();
        return;
      }
      keepAlive = setInterval(() => {
        if (cleaned || (controller.desiredSize ?? 0) <= 0) return;
        try {
          controller.enqueue(serializeSseKeepAlive());
        } catch (error) {
          fail(error);
        }
      }, SSE_KEEP_ALIVE_MS);
      keepAlive.unref?.();

      heartbeat = setInterval(() => {
        if (cleaned) return;
        void retainLease().catch(fail);
      }, ACP_SSE_LEASE_RENEW_INTERVAL_MS);
      heartbeat.unref?.();

      const emit: EmitAcpMessage = async (message, eventId) => {
        while (!abort.signal.aborted && (controller.desiredSize ?? 0) <= 0) {
          // oxlint-disable-next-line no-await-in-loop -- Wait until the stream has room for the next message.
          await sleep(EVENT_POLL_INTERVAL_MS, abort.signal);
        }
        if (
          abort.signal.aborted ||
          !(await connectionIsLive(args.state, args.route.connectionId))
        ) {
          abort.abort();
          return false;
        }
        await retainLease();
        controller.enqueue(serializeSseMessage(message, eventId));
        return true;
      };

      const pump = async (): Promise<void> => {
        let cursor = await readStreamCursor(args.state, args.route);
        if (args.lastEventId !== undefined) {
          const resumed = cursorFromEventId(
            args.lastEventId,
            await readStreamItems(args.state, args.route),
          );
          if (resumed) cursor = resumed.cursor;
        }
        controller.enqueue(serializeSseEventId(eventIdOf(cursor)));
        /* oxlint-disable no-await-in-loop -- Pump stream items in order, one at a time. */
        while (!abort.signal.aborted) {
          if (!(await connectionIsLive(args.state, args.route.connectionId))) {
            return;
          }
          if (args.maintain && Date.now() >= nextMaintenanceAtMs) {
            nextMaintenanceAtMs = Date.now() + SSE_MAINTENANCE_INTERVAL_MS;
            await args.maintain();
          }

          const items = await readStreamItems(args.state, args.route);
          const cursorIndex = cursor
            ? items.findIndex((item) => item.id === cursor?.itemId)
            : -1;
          const resuming = cursor?.promptAfterSeq !== undefined;
          const pending = items.slice(
            cursorIndex < 0 ? 0 : resuming ? cursorIndex : cursorIndex + 1,
          );
          if (pending.length === 0) {
            await sleep(EVENT_POLL_INTERVAL_MS, abort.signal);
            continue;
          }

          for (const item of pending) {
            if (abort.signal.aborted) return;
            await retainLease();
            const resumeAfterSeq =
              item.id === cursor?.itemId ? cursor.promptAfterSeq : undefined;
            const promptAfterSeq =
              item.output.kind === "prompt"
                ? (resumeAfterSeq ?? item.output.afterSeq)
                : undefined;
            cursor = { itemId: item.id };
            if (promptAfterSeq !== undefined) {
              cursor.promptAfterSeq = promptAfterSeq;
            }
            await writeStreamCursor(args.state, args.route, cursor);
            let delivered: boolean;
            if (item.output.kind === "message") {
              delivered = await emit(item.output.message, item.id);
            } else {
              const sessionId = args.route.sessionId;
              if (!sessionId) {
                throw new Error(
                  `ACP ${item.output.kind} output requires a session stream`,
                );
              }
              delivered =
                item.output.kind === "replay"
                  ? await streamSessionReplay({
                      conversations: args.conversations,
                      emit: async (message) => await emit(message, item.id),
                      sessionId,
                      signal: abort.signal,
                    })
                  : await streamPrompt({
                      afterSeq: resumeAfterSeq ?? item.output.afterSeq,
                      conversations: args.conversations,
                      connectionId: args.route.connectionId,
                      emit,
                      itemId: item.id,
                      output: item.output,
                      saveProgress: async (afterSeq) => {
                        await retainLease();
                        await writeStreamCursor(args.state, args.route, {
                          itemId: item.id,
                          promptAfterSeq: afterSeq,
                        });
                      },
                      sessionId,
                      signal: abort.signal,
                      state: args.state,
                    });
            }
            if (!delivered || abort.signal.aborted) return;
            if (promptAfterSeq !== undefined) {
              cursor = { itemId: item.id };
              await retainLease();
              await writeStreamCursor(args.state, args.route, cursor);
            }
          }
        }
        /* oxlint-enable no-await-in-loop */
      };

      void pump()
        .catch((error: unknown) => {
          if (!cleaned && !args.requestSignal.aborted) fail(error);
        })
        // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the returned promise.
        .finally(cleanup);
    },
    async cancel() {
      await cleanup();
    },
  });
}
