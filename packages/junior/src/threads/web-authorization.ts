import type { StateAdapter } from "chat";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import type {
  OAuthAuthorization,
  OAuthAuthorizationRequest,
} from "@/chat/oauth-authorization";
import { mapBounded } from "@/fan-out";
import { readLegacyThreadKeys } from "@/threads/legacy-keys";

const WEB_AUTHORIZATION_PREFIX = "junior:web_authorization:v1";
const MAX_PENDING_PROVIDERS = 20;

type WebAuthorizationTarget = {
  actorId: string;
  threadId: string;
  provider: string;
};

const webAuthorizationSchema = z.object({
  actorId: z.string(),
  threadId: z.string(),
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
  provider,
}: WebAuthorizationTarget): string {
  return `${WEB_AUTHORIZATION_PREFIX}:${threadId}:${actorId}:provider:${provider}`;
}

export function createWebAuthorization(
  app: { state: StateAdapter },
  args: { actorId: string; threadId: string; turnId?: string },
): OAuthAuthorization {
  return {
    callback: "gateway",
    createState: async () => randomUUID(),
    deliver: async (request: OAuthAuthorizationRequest, { provider }) => {
      const state: WebAuthorizationState = { ...request, ...args, provider };
      await app.state.set(
        authorizationKey({ ...args, provider }),
        JSON.stringify(state),
        request.expiresInMs,
      );
      await app.state.appendToList(
        providersKey(args.threadId, args.actorId),
        provider,
        { maxLength: MAX_PENDING_PROVIDERS, ttlMs: request.expiresInMs },
      );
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
  args: { actorId: string; threadId: string; turnId?: string },
): Promise<void> {
  if (args.turnId) {
    const legacy = await readLegacyWebAuthorization(app, args);
    if (legacy?.turnId && legacy.turnId !== args.turnId) return;
  }
  await app.state.delete(legacyAuthorizationKey(args.threadId, args.actorId));
}

export async function listWebAuthorizations(
  app: { state: StateAdapter },
  args: { actorId: string; threadId: string },
): Promise<WebAuthorizationCard[]> {
  const providers = new Set(
    (await app.state.getList(providersKey(args.threadId, args.actorId))).filter(
      (provider): provider is string => typeof provider === "string",
    ),
  );
  const [legacy, authorizations] = await Promise.all([
    readLegacyWebAuthorization(app, args),
    mapBounded([...providers], (provider) =>
      getWebAuthorization(app, { ...args, provider }),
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
  target: WebAuthorizationTarget,
): Promise<void> {
  await Promise.all([
    app.state.delete(authorizationKey(target)),
    deleteLegacyWebAuthorization(app, target),
  ]);
}
