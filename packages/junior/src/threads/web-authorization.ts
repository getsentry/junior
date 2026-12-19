import type { StateAdapter } from "chat";
import { randomUUID } from "node:crypto";
import type {
  OAuthAuthorization,
  OAuthAuthorizationRequest,
} from "@/chat/oauth-authorization";
import { readLegacyThreadKeys } from "@/threads/legacy-keys";

const WEB_AUTHORIZATION_PREFIX = "junior:web_authorization:v1";

export interface WebAuthorizationState extends OAuthAuthorizationRequest {
  actorId: string;
  threadId: string;
  turnId?: string;
}

function authorizationKey(threadId: string, actorId: string): string {
  return `${WEB_AUTHORIZATION_PREFIX}:${threadId}:${actorId}`;
}

export function createWebAuthorization(
  app: { state: StateAdapter },
  args: { actorId: string; threadId: string; turnId?: string },
): OAuthAuthorization {
  return {
    callback: "gateway",
    createState: async () => randomUUID(),
    deliver: async (request: OAuthAuthorizationRequest) => {
      await app.state.set(
        authorizationKey(args.threadId, args.actorId),
        JSON.stringify({ ...request, ...args } satisfies WebAuthorizationState),
        request.expiresInMs,
      );
    },
  };
}

export async function getWebAuthorization(
  app: { state: StateAdapter },
  args: {
    actorId: string;
    threadId: string;
  },
): Promise<WebAuthorizationState | undefined> {
  const value = await app.state.get(
    authorizationKey(args.threadId, args.actorId),
  );
  if (typeof value !== "string") return undefined;
  try {
    const parsed = readLegacyThreadKeys(
      JSON.parse(value) as Partial<WebAuthorizationState>,
    );
    if (
      parsed.actorId !== args.actorId ||
      parsed.threadId !== args.threadId ||
      typeof parsed.authorizationUrl !== "string" ||
      typeof parsed.label !== "string" ||
      typeof parsed.completionText !== "string"
    ) {
      return undefined;
    }
    return parsed as WebAuthorizationState;
  } catch {
    return undefined;
  }
}

export async function deleteWebAuthorization(
  app: { state: StateAdapter },
  args: {
    actorId: string;
    threadId: string;
  },
): Promise<void> {
  await app.state.delete(authorizationKey(args.threadId, args.actorId));
}
