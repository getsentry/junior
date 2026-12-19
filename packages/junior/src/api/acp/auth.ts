import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import { userSchema, type User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { resolvePublicOrigin } from "@/api/public-origin";
import { fenceLock, withLock } from "@/chat/state/locks";
import {
  ACP_REFRESH_META,
  credentialHash,
  credentialHashSchema,
  newCredential,
} from "./connection";
import { bindAcpConnectionUser, connectionKey } from "./connection-state";
import { MUTATION_LOCK_OPTIONS, type AcpLock, type AcpState } from "./state";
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
  return `${connectionKey(connectionId)}:authorization`;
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
    (await state.get(authorizationKey(transactionId, true))) ??
    (await state.get(authorizationKey(transactionId)));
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
      await fenceLock(state, lock);
      await state.delete(authorizationPointerKey(connectionId));
    },
    MUTATION_LOCK_OPTIONS,
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP authorization pointer control");
  }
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
        await fenceLock(args.state, lock);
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
      await fenceLock(args.state, lock);
      await args.state.set(
        storedAuthorizationKey(authorization),
        authorization,
        ACP_STATE_TTL_MS,
      );
      await fenceLock(args.state, lock);
      await args.state.set(
        authorizationPointerKey(args.connectionId),
        { expiresAtMs: authorization.expiresAtMs, transactionId },
        ACP_STATE_TTL_MS,
      );
      return { transactionId, userCode };
    },
    MUTATION_LOCK_OPTIONS,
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

const cancellationMessages = {
  cancelled: "Sign-in was cancelled",
  replaced: "A new sign-in request replaced this one",
  expired: "Sign-in request expired",
  conflict: "Sign-in could not bind this connection",
};

async function finishAuthorization(
  state: AcpState,
  lock: AcpLock,
  authorization: AcpAuthorization,
  outcome: "completed" | keyof typeof cancellationMessages,
): Promise<"busy" | "completed" | "expired"> {
  const { connectionId, elicitationId, requestId, requestKey } = authorization;
  const response: acp.AnyResponse =
    outcome === "completed"
      ? {
          jsonrpc: "2.0",
          id: requestId,
          result: authorization.refreshHash
            ? { _meta: { [ACP_REFRESH_META]: true } }
            : {},
        }
      : {
          jsonrpc: "2.0",
          id: requestId,
          error: acp.RequestError.requestCancelled(
            undefined,
            cancellationMessages[outcome],
          ).toErrorResponse(),
        };
  const result = await completeAcpRequest({
    connectionId,
    receipt: completionReceipt(authorization, response),
    requestKey,
    state,
  });
  if (result === "full") return "busy";
  await fenceLock(state, lock);
  await deleteAuthorizationPointer(state, connectionId, elicitationId);
  await state.delete(storedAuthorizationKey(authorization));
  if (authorization.loopback)
    await state.delete(callbackGrantKey(elicitationId));
  return result;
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
  const code = newCredential();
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
      if (!authorization) return "expired" as const;
      let outcome: "completed" | "conflict" | "expired" = "expired";
      if (authorization.expiresAtMs > Date.now()) {
        const user = await verifiedUser(args.state, authorization, args);
        if (!user) return "invalid" as const;
        outcome = await bindAcpConnectionUser({
          connectionId: authorization.connectionId,
          credentialHash: authorization.credentialHash,
          refreshHash: authorization.refreshHash,
          state: args.state,
          user: userSchema.parse(user),
        });
      }
      const completion = await finishAuthorization(
        args.state,
        lock,
        authorization,
        outcome,
      );
      return completion === "completed" ? outcome : completion;
    },
    MUTATION_LOCK_OPTIONS,
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP authorization control");
  }
  return result.value;
}

const acceptedSchema = z.object({
  result: z.object({ action: z.literal("accept") }),
});

export async function handleAcpAuthorizationResponse(args: {
  connectionId: string;
  response: acp.AnyResponse;
  state: AcpState;
}): Promise<void> {
  const id = z.string().uuid().safeParse(args.response.id);
  if (!id.success || acceptedSchema.safeParse(args.response).success) return;
  const result = await withLock(
    args.state,
    authorizationLockKey(id.data),
    async (lock) => {
      const authorization = await readAuthorization(args.state, id.data);
      if (authorization?.connectionId !== args.connectionId) return;
      await finishAuthorization(args.state, lock, authorization, "cancelled");
    },
    MUTATION_LOCK_OPTIONS,
  );
  if (!result.acquired) {
    throw new Error("Timed out acquiring ACP authorization control");
  }
}

export async function cancelPendingAcpAuthorization(args: {
  reason: "expired" | "replaced";
  connectionId: string;
  state: AcpState;
}): Promise<void> {
  const pointer = await readAuthorizationPointer(args.state, args.connectionId);
  if (
    !pointer ||
    (args.reason === "expired" && pointer.expiresAtMs > Date.now())
  )
    return;

  await withLock(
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
        return;
      }
      if (args.reason === "expired" && authorization.expiresAtMs > Date.now())
        return;
      await finishAuthorization(args.state, lock, authorization, args.reason);
    },
    MUTATION_LOCK_OPTIONS,
  );
}
