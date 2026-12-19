import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import { userSchema, type User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { resolvePublicOrigin } from "@/api/public-origin";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";
import {
  ACP_REFRESH_META,
  credentialHash,
  credentialHashSchema,
} from "./connection";
import { bindAcpConnectionUser } from "./connection-state";
import type { AcpState } from "./state";
import {
  ACP_STATE_TTL_MS,
  completeAcpRequest,
  type AcpRequestReceipt,
} from "./transport";
import {
  ACP_AUTHORIZATION_TTL_MS,
  acpCallbackUrl,
  acpChallenge,
  acpLoopbackSchema,
  type AcpExchange,
  type AcpLoopback,
} from "./loopback";

const LOCK_WAIT_MS = 5_000;
const jsonRpcIdSchema = z.union([z.string(), z.number().finite(), z.null()]);

const acpAuthorizationSchema = z
  .object({
    connectionId: z.string().uuid(),
    credentialHash: credentialHashSchema,
    elicitationId: z.string().uuid(),
    expiresAtMs: z.number().int().positive(),
    requestId: jsonRpcIdSchema,
    requestKey: z.string().min(1),
    userCodeHash: credentialHashSchema.optional(),
    loopback: acpLoopbackSchema.optional(),
    refreshHash: credentialHashSchema.optional(),
  })
  .strict();

const acpAuthorizationPointerSchema = z
  .object({
    expiresAtMs: z.number().int().positive(),
    transactionId: z.string().uuid(),
  })
  .strict();

type AcpAuthorization = z.output<typeof acpAuthorizationSchema>;

export type AcpAuthorizationCompletion =
  | "busy"
  | "completed"
  | "conflict"
  | "expired"
  | "invalid";

export const ACP_AUTH_METHOD_ID = "junior";

export function acpAuthMethod(agentName: string): acp.AuthMethod {
  return {
    id: ACP_AUTH_METHOD_ID,
    name: `Sign in to ${agentName}`,
    description: "Sign in with the Google account that this app allows.",
  };
}

function authorizationKey(transactionId: string, extended = false): string {
  return `junior:acp:v1:${extended ? "authorization-v2" : "authorization"}:${transactionId}`;
}

function storedAuthorizationKey(authorization: AcpAuthorization) {
  return authorizationKey(
    authorization.elicitationId,
    Boolean(authorization.loopback || authorization.refreshHash),
  );
}

function authorizationLockKey(transactionId: string): string {
  return `${authorizationKey(transactionId)}:lock`;
}

function authorizationPointerKey(connectionId: string): string {
  return `junior:acp:v1:connection:${connectionId}:authorization`;
}

function authorizationPointerLockKey(connectionId: string): string {
  return `${authorizationPointerKey(connectionId)}:lock`;
}

function createUserCode(): string {
  const value = randomBytes(6).toString("hex").toUpperCase();
  return `${value.slice(0, 4)}-${value.slice(4, 8)}-${value.slice(8, 12)}`;
}

function userCodeHash(value: string): string {
  return credentialHash(value.trim().replaceAll("-", "").toUpperCase());
}

function userCodeMatches(value: string, expectedHash: string): boolean {
  const actual = Buffer.from(userCodeHash(value), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function authorizationBaseURL(request: Request, configured?: string): URL {
  const url = resolvePublicOrigin(request, configured);
  if (!url) {
    throw acp.RequestError.internalError(
      undefined,
      "ACP sign-in requires a configured public base URL",
    );
  }
  return url;
}

async function readAuthorization(
  state: AcpState,
  transactionId: string,
): Promise<AcpAuthorization | undefined> {
  const value =
    (await state.get(authorizationKey(transactionId))) ??
    (await state.get(authorizationKey(transactionId, true)));
  return value === null || value === undefined
    ? undefined
    : acpAuthorizationSchema.parse(value);
}

async function readAuthorizationPointer(
  state: AcpState,
  connectionId: string,
): Promise<z.output<typeof acpAuthorizationPointerSchema> | undefined> {
  const value = await state.get(authorizationPointerKey(connectionId));
  return value === null || value === undefined
    ? undefined
    : acpAuthorizationPointerSchema.parse(value);
}

async function deleteAuthorizationPointer(
  state: AcpState,
  connectionId: string,
  transactionId: string,
): Promise<void> {
  const result = await withLock(
    state,
    authorizationPointerLockKey(connectionId),
    async (lock) => {
      const pointer = await readAuthorizationPointer(state, connectionId);
      if (pointer?.transactionId !== transactionId) return;
      await fenceLock(state, lock, MUTATION_LOCK_TTL_MS);
      await state.delete(authorizationPointerKey(connectionId));
    },
    {
      keepAlive: true,
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: LOCK_WAIT_MS,
    },
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP authorization pointer control");
  }
}

async function deleteAuthorization(
  state: AcpState,
  authorization: AcpAuthorization,
  transactionId: string,
): Promise<void> {
  await deleteAuthorizationPointer(
    state,
    authorization.connectionId,
    transactionId,
  );
  await state.delete(storedAuthorizationKey(authorization));
  if (authorization.loopback)
    await state.delete(callbackGrantKey(transactionId));
}

function completionReceipt(
  authorization: AcpAuthorization,
  response: acp.AnyResponse,
): AcpRequestReceipt {
  return {
    deliveryKey: `${authorization.requestKey}:authorization-complete`,
    outputs: [
      {
        kind: "message",
        message: {
          jsonrpc: "2.0",
          method: acp.methods.client.elicitation.complete,
          params: { elicitationId: authorization.elicitationId },
        },
      },
      { kind: "message", message: response },
    ],
  };
}

function cancelledMessage(
  requestId: acp.JsonRpcId,
  message = "Sign-in was cancelled",
): acp.AnyResponse {
  return {
    jsonrpc: "2.0",
    id: requestId,
    error: acp.RequestError.requestCancelled(
      undefined,
      message,
    ).toErrorResponse(),
  };
}

export async function beginAcpAuthorization(args: {
  loopback?: AcpLoopback | undefined;
  refreshHash?: string | undefined;
  agentName: string;
  baseURL?: string | undefined;
  connectionId: string;
  credentialHash: string;
  request: Request;
  requestId: acp.JsonRpcId;
  requestKey: string;
  state: AcpState;
}): Promise<AcpRequestReceipt> {
  const url = authorizationBaseURL(args.request, args.baseURL);
  await cancelPendingAcpAuthorization({
    connectionId: args.connectionId,
    state: args.state,
    reason: "replaced",
  });
  const result = await withLock(
    args.state,
    authorizationPointerLockKey(args.connectionId),
    async (lock) => {
      const pointer = await readAuthorizationPointer(
        args.state,
        args.connectionId,
      );
      if (pointer) {
        const pending = await readAuthorization(
          args.state,
          pointer.transactionId,
        );
        if (pending?.connectionId === args.connectionId) {
          throw acp.RequestError.invalidRequest(
            undefined,
            "Sign-in is already in progress",
          );
        }
        await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
        await args.state.delete(authorizationPointerKey(args.connectionId));
      }

      const transactionId = randomUUID();
      const userCode = args.loopback ? undefined : createUserCode();
      const authorization = acpAuthorizationSchema.parse({
        connectionId: args.connectionId,
        credentialHash: args.credentialHash,
        elicitationId: transactionId,
        expiresAtMs: Date.now() + ACP_AUTHORIZATION_TTL_MS,
        requestId: args.requestId,
        requestKey: args.requestKey,
        ...(userCode
          ? { userCodeHash: userCodeHash(userCode) }
          : { loopback: args.loopback }),
      });
      if (args.refreshHash) authorization.refreshHash = args.refreshHash;
      await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
      await args.state.set(
        storedAuthorizationKey(authorization),
        authorization,
        ACP_STATE_TTL_MS,
      );
      await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
      await args.state.set(
        authorizationPointerKey(args.connectionId),
        { expiresAtMs: authorization.expiresAtMs, transactionId },
        ACP_STATE_TTL_MS,
      );
      return { transactionId, userCode };
    },
    {
      keepAlive: true,
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: LOCK_WAIT_MS,
    },
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP authorization pointer control");
  }
  const { transactionId, userCode } = result.value;
  url.pathname = `/_junior/acp/auth/${transactionId}`;
  const params = {
    mode: "url",
    message: userCode
      ? `Sign in to ${args.agentName} in your browser. Enter verification code ${userCode}.`
      : `Sign in to ${args.agentName} in a browser on this computer.`,
    elicitationId: transactionId,
    requestId: args.requestId,
    url: url.toString(),
  } satisfies acp.CreateElicitationRequest;
  return {
    deliveryKey: `${args.requestKey}:authorization-start`,
    outputs: [
      {
        kind: "message",
        message: {
          jsonrpc: "2.0",
          id: transactionId,
          method: acp.methods.client.elicitation.create,
          params,
        },
      },
    ],
  };
}

async function finishAuthorization(args: {
  authorization: AcpAuthorization;
  response: acp.AnyResponse;
  state: AcpState;
}): Promise<"busy" | "completed" | "expired"> {
  const result = await completeAcpRequest({
    connectionId: args.authorization.connectionId,
    receipt: completionReceipt(args.authorization, args.response),
    requestKey: args.authorization.requestKey,
    state: args.state,
  });
  return result === "full" ? "busy" : result;
}

function callbackGrantKey(transactionId: string): string {
  return `junior:acp:v1:grant:${transactionId}`;
}

const callbackGrantSchema = z.strictObject({
  codeHash: credentialHashSchema,
  user: userSchema,
});

export async function acpSignInMode(state: AcpState, transactionId: string) {
  const authorization = await readAuthorization(state, transactionId);
  if (!authorization || authorization.expiresAtMs <= Date.now()) return;
  return {
    desktop: Boolean(authorization.loopback),
    persistent: Boolean(authorization.refreshHash),
  };
}

export async function approveAcpDesktop(args: {
  state: AcpState;
  transactionId: string;
  user: User;
}): Promise<URL | undefined> {
  const authorization = await readAuthorization(args.state, args.transactionId);
  if (!authorization?.loopback || authorization.expiresAtMs <= Date.now())
    return undefined;
  const { port, state } = authorization.loopback;
  const code = randomBytes(32).toString("base64url");
  await args.state.set(
    callbackGrantKey(args.transactionId),
    callbackGrantSchema.parse({
      codeHash: credentialHash(code),
      user: args.user,
    }),
    60_000,
  );
  const url = acpCallbackUrl(port);
  url.searchParams.set("code", code);
  url.searchParams.set("state", state);
  url.searchParams.set("transactionId", args.transactionId);
  return url;
}

type AuthorizationProof =
  | { user: User; userCode: string }
  | { connectionId: string; exchange: AcpExchange };

async function verifiedUser(
  state: AcpState,
  authorization: AcpAuthorization,
  proof: AuthorizationProof,
): Promise<User | undefined> {
  if ("userCode" in proof) {
    return !authorization.loopback &&
      authorization.userCodeHash &&
      userCodeMatches(proof.userCode, authorization.userCodeHash)
      ? proof.user
      : undefined;
  }
  if (
    !authorization.loopback ||
    authorization.connectionId !== proof.connectionId ||
    acpChallenge(proof.exchange.verifier) !== authorization.loopback.challenge
  )
    return undefined;
  const grant = callbackGrantSchema.safeParse(
    await state.get(callbackGrantKey(authorization.elicitationId)),
  );
  if (
    !grant.success ||
    credentialHash(proof.exchange.code) !== grant.data.codeHash
  )
    return undefined;
  return grant.data.user;
}

export async function completeAcpAuthorization(
  args: {
    state: AcpState;
    transactionId: string;
  } & AuthorizationProof,
): Promise<AcpAuthorizationCompletion> {
  const result = await withLock(
    args.state,
    authorizationLockKey(args.transactionId),
    async (lock) => {
      const authorization = await readAuthorization(
        args.state,
        args.transactionId,
      );
      if (!authorization) {
        return "expired" as const;
      }
      if (authorization.expiresAtMs <= Date.now()) {
        const completion = await finishAuthorization({
          authorization,
          response: cancelledMessage(
            authorization.requestId,
            "Sign-in request expired",
          ),
          state: args.state,
        });
        if (completion === "busy") return completion;
        await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
        await deleteAuthorization(
          args.state,
          authorization,
          args.transactionId,
        );
        return "expired" as const;
      }
      const user = await verifiedUser(args.state, authorization, args);
      if (!user) {
        return "invalid" as const;
      }
      const binding = await bindAcpConnectionUser({
        connectionId: authorization.connectionId,
        credentialHash: authorization.credentialHash,
        refreshHash: authorization.refreshHash,
        state: args.state,
        user: userSchema.parse(user),
      });
      if (binding !== "completed") {
        const completion = await finishAuthorization({
          authorization,
          response: cancelledMessage(
            authorization.requestId,
            "Sign-in could not bind this connection",
          ),
          state: args.state,
        });
        if (completion !== "completed") return completion;
        await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
        await deleteAuthorization(
          args.state,
          authorization,
          args.transactionId,
        );
        return binding;
      }
      const completion = await finishAuthorization({
        authorization,
        response: {
          jsonrpc: "2.0",
          id: authorization.requestId,
          result: authorization.refreshHash
            ? { _meta: { [ACP_REFRESH_META]: true } }
            : {},
        },
        state: args.state,
      });
      if (completion !== "completed") return completion;
      await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
      await deleteAuthorization(args.state, authorization, args.transactionId);
      return "completed" as const;
    },
    {
      keepAlive: true,
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: LOCK_WAIT_MS,
    },
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP authorization control");
  }
  return result.value;
}

export async function handleAcpAuthorizationResponse(args: {
  connectionId: string;
  response: acp.AnyResponse;
  state: AcpState;
}): Promise<"accepted" | "cancelled" | "ignored"> {
  if (typeof args.response.id !== "string") return "ignored";
  const parsedId = z.string().uuid().safeParse(args.response.id);
  if (!parsedId.success) return "ignored";
  const authorization = await readAuthorization(args.state, parsedId.data);
  if (!authorization || authorization.connectionId !== args.connectionId) {
    return "ignored";
  }
  const action =
    "result" in args.response &&
    typeof args.response.result === "object" &&
    args.response.result !== null &&
    "action" in args.response.result &&
    typeof args.response.result.action === "string"
      ? args.response.result.action
      : undefined;
  if (action === "accept") return "accepted";

  const result = await withLock(
    args.state,
    authorizationLockKey(parsedId.data),
    async (lock) => {
      const current = await readAuthorization(args.state, parsedId.data);
      if (!current || current.connectionId !== args.connectionId) return false;
      const completion = await finishAuthorization({
        authorization: current,
        response: cancelledMessage(current.requestId),
        state: args.state,
      });
      if (completion === "busy") return false;
      await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
      await deleteAuthorization(args.state, current, parsedId.data);
      return true;
    },
    {
      keepAlive: true,
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: LOCK_WAIT_MS,
    },
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP authorization control");
  }
  return result.value ? "cancelled" : "ignored";
}

export async function cancelPendingAcpAuthorization(args: {
  reason: "expired" | "replaced";
  connectionId: string;
  state: AcpState;
}): Promise<boolean> {
  const pointer = await readAuthorizationPointer(args.state, args.connectionId);
  if (
    !pointer ||
    (args.reason === "expired" && pointer.expiresAtMs > Date.now())
  )
    return false;

  const result = await withLock(
    args.state,
    authorizationLockKey(pointer.transactionId),
    async (lock) => {
      const authorization = await readAuthorization(
        args.state,
        pointer.transactionId,
      );
      if (!authorization || authorization.connectionId !== args.connectionId) {
        await deleteAuthorizationPointer(
          args.state,
          args.connectionId,
          pointer.transactionId,
        );
        return false;
      }
      if (args.reason === "expired" && authorization.expiresAtMs > Date.now())
        return false;
      const completion = await finishAuthorization({
        authorization,
        response: cancelledMessage(
          authorization.requestId,
          args.reason === "expired"
            ? "Sign-in request expired"
            : "A new sign-in request replaced this one",
        ),
        state: args.state,
      });
      if (completion === "busy") return false;
      await fenceLock(args.state, lock, MUTATION_LOCK_TTL_MS);
      await deleteAuthorization(
        args.state,
        authorization,
        pointer.transactionId,
      );
      return true;
    },
    {
      keepAlive: true,
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: LOCK_WAIT_MS,
    },
  );
  if (!result.acquired) return false;
  return result.value;
}
