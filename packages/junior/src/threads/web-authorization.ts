import type { StateAdapter } from "chat";
import { randomUUID } from "node:crypto";
import type { OAuthAuthorizationRequest } from "@/chat/oauth-authorization";

const WEB_AUTHORIZATION_PREFIX = "junior:web_authorization:v1";

export interface WebAuthorizationState extends OAuthAuthorizationRequest {
  actorId: string;
  conversationId: string;
  turnId?: string;
}

function authorizationKey(conversationId: string, actorId: string): string {
  return `${WEB_AUTHORIZATION_PREFIX}:${conversationId}:${actorId}`;
}

export function createWebAuthorization(
  app: { state: StateAdapter },
  args: { actorId: string; conversationId: string; turnId?: string },
) {
  return {
    createState: async () => randomUUID(),
    deliver: async (request: OAuthAuthorizationRequest) => {
      await app.state.set(
        authorizationKey(args.conversationId, args.actorId),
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
    conversationId: string;
  },
): Promise<WebAuthorizationState | undefined> {
  const value = await app.state.get(
    authorizationKey(args.conversationId, args.actorId),
  );
  if (typeof value !== "string") return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<WebAuthorizationState>;
    if (
      parsed.actorId !== args.actorId ||
      parsed.conversationId !== args.conversationId ||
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
    conversationId: string;
  },
): Promise<void> {
  await app.state.delete(authorizationKey(args.conversationId, args.actorId));
}
