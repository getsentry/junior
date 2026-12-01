import type { StateAdapter } from "chat";
import { randomUUID } from "node:crypto";
import type { OAuthAuthorizationRequest } from "@/chat/oauth-authorization";
import { OAUTH_STATE_TTL_MS } from "@/chat/oauth-flow";

const WEB_AUTHORIZATION_PREFIX = "junior:web_authorization:v1";
// The prompt shows its link only while the link works. The person's next
// Message asks for a new link.
const WEB_AUTHORIZATION_TTL_MS = OAUTH_STATE_TTL_MS;

/** Pending web authorization saved for one Actor and Conversation. */
export interface WebAuthorizationState extends OAuthAuthorizationRequest {
  actorId: string;
  conversationId: string;
  /** The core Turn whose link this is. Main's prompts have none. */
  turnId?: string;
}

function authorizationKey(conversationId: string, actorId: string): string {
  return `${WEB_AUTHORIZATION_PREFIX}:${conversationId}:${actorId}`;
}

/** Build authorization delivery for one web turn. */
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
        WEB_AUTHORIZATION_TTL_MS,
      );
    },
  };
}

/** Read the pending authorization request for one web actor. */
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

/** Remove a web authorization request after the parked turn continues. */
export async function deleteWebAuthorization(
  app: { state: StateAdapter },
  args: {
    actorId: string;
    conversationId: string;
  },
): Promise<void> {
  await app.state.delete(authorizationKey(args.conversationId, args.actorId));
}
