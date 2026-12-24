import type { StateAdapter } from "chat";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import type {
  OAuthAuthorization,
  OAuthAuthorizationRequest,
} from "@/chat/oauth-authorization";
import { mapBounded } from "@/fan-out";
import { MCP_AUTH_SESSION_TTL_MS } from "@/chat/mcp/auth-store";
import {
  authorizationKindSchema,
  type AuthorizationKind,
} from "@/threads/history";
import { readLegacyThreadKeys } from "@/chat/state/legacy-thread-keys";

const WEB_AUTHORIZATION_PREFIX = "junior:web_authorization:v1";
const MAX_PENDING_PROVIDERS = 20;
const PROVIDERS_TTL_MS = MCP_AUTH_SESSION_TTL_MS;

type WebAuthorizationTarget = {
  actorId: string;
  threadId: string;
  kind: AuthorizationKind;
  provider: string;
};

const webAuthorizationSchema = z.object({
  actorId: z.string(),
  threadId: z.string(),
  kind: authorizationKindSchema,
  provider: z.string(),
  turnId: z.string().optional(),
  authorizationUrl: z.string(),
  completionText: z.string(),
  label: z.string(),
  expiresInMs: z.number(),
});

export type WebAuthorizationState = z.output<typeof webAuthorizationSchema>;

export type WebAuthorizationCard = Pick<
  WebAuthorizationState,
  "authorizationUrl" | "completionText" | "label"
>;

const legacyWebAuthorizationSchema = webAuthorizationSchema.omit({
  kind: true,
  provider: true,
  expiresInMs: true,
});

function legacyAuthorizationKey(threadId: string, actorId: string): string {
  return `${WEB_AUTHORIZATION_PREFIX}:${threadId}:${actorId}`;
}

function providersKey(threadId: string, actorId: string): string {
  return `${WEB_AUTHORIZATION_PREFIX}:${threadId}:${actorId}:providers`;
}

function authorizationKey({
  threadId,
  actorId,
  kind,
  provider,
}: WebAuthorizationTarget): string {
  return `${WEB_AUTHORIZATION_PREFIX}:${threadId}:${actorId}:provider:${kind}:${provider}`;
}

const providerEntrySchema = z.object({
  kind: authorizationKindSchema,
  provider: z.string(),
});

export function createWebAuthorization(
  app: { state: StateAdapter },
  args: { actorId: string; threadId: string; turnId?: string },
): OAuthAuthorization {
  return {
    callback: "gateway",
    createState: async () => randomUUID(),
    deliver: async (request: OAuthAuthorizationRequest, { kind, provider }) => {
      const state: WebAuthorizationState = {
        ...request,
        ...args,
        kind,
        provider,
      };
      await app.state.set(
        authorizationKey({ ...args, kind, provider }),
        JSON.stringify(state),
        request.expiresInMs,
      );
      await app.state.appendToList(
        providersKey(args.threadId, args.actorId),
        JSON.stringify({ kind, provider }),
        {
          maxLength: MAX_PENDING_PROVIDERS,
          ttlMs: Math.max(request.expiresInMs, PROVIDERS_TTL_MS),
        },
      );
      return "in_context";
    },
  };
}

export async function getWebAuthorization(
  app: { state: StateAdapter },
  target: WebAuthorizationTarget,
): Promise<WebAuthorizationState | undefined> {
  const value = await app.state.get(authorizationKey(target));
  if (typeof value !== "string") return undefined;
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return undefined;
  }
  const parsed = webAuthorizationSchema.safeParse(json).data;
  return parsed &&
    parsed.actorId === target.actorId &&
    parsed.threadId === target.threadId &&
    parsed.kind === target.kind &&
    parsed.provider === target.provider
    ? parsed
    : undefined;
}

async function readLegacyWebAuthorization(
  app: { state: StateAdapter },
  args: { actorId: string; threadId: string },
): Promise<z.output<typeof legacyWebAuthorizationSchema> | undefined> {
  const value = await app.state.get(
    legacyAuthorizationKey(args.threadId, args.actorId),
  );
  if (typeof value !== "string") return undefined;
  let json: unknown;
  try {
    json = readLegacyThreadKeys(JSON.parse(value));
  } catch {
    return undefined;
  }
  const parsed = legacyWebAuthorizationSchema.safeParse(json).data;
  return parsed?.actorId === args.actorId && parsed.threadId === args.threadId
    ? parsed
    : undefined;
}

export async function deleteLegacyWebAuthorization(
  app: { state: StateAdapter },
  args: { actorId: string; threadId: string; turnId: string },
): Promise<void> {
  const legacy = await readLegacyWebAuthorization(app, args);
  if (!legacy || (legacy.turnId && legacy.turnId !== args.turnId)) return;
  await app.state.delete(legacyAuthorizationKey(args.threadId, args.actorId));
}

function parseProviderEntry(
  value: unknown,
): z.output<typeof providerEntrySchema> | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return providerEntrySchema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}

export async function listWebAuthorizations(
  app: { state: StateAdapter },
  args: { actorId: string; threadId: string },
): Promise<WebAuthorizationCard[]> {
  const entries = new Map(
    (
      await app.state.getList(providersKey(args.threadId, args.actorId))
    ).flatMap((value) => {
      const entry = parseProviderEntry(value);
      return entry ? [[`${entry.kind}:${entry.provider}`, entry] as const] : [];
    }),
  );
  const [legacy, authorizations] = await Promise.all([
    readLegacyWebAuthorization(app, args),
    mapBounded([...entries.values()], (entry) =>
      getWebAuthorization(app, { ...args, ...entry }),
    ),
  ]);
  return [legacy, ...authorizations].flatMap((authorization) =>
    authorization
      ? [
          {
            authorizationUrl: authorization.authorizationUrl,
            completionText: authorization.completionText,
            label: authorization.label,
          },
        ]
      : [],
  );
}

export async function deleteWebAuthorization(
  app: { state: StateAdapter },
  target: WebAuthorizationTarget & { turnId: string },
): Promise<void> {
  await Promise.all([
    app.state.delete(authorizationKey(target)),
    deleteLegacyWebAuthorization(app, target),
  ]);
}
