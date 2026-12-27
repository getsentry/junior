export interface OAuthAuthorizationRequest {
  authorizationUrl: string;
  completionText: string;
  label: string;
  expiresInMs: number;
}

export type OAuthCallbackRoute = "gateway" | "loopback";

export type PrivateDeliveryResult = "in_context" | "fallback_dm" | false;

export interface OAuthAuthorization {
  callback: OAuthCallbackRoute;
  createState?: (() => Promise<string>) | undefined;
  deliver: (
    request: OAuthAuthorizationRequest,
    target: { kind: "mcp" | "plugin"; provider: string },
  ) => Promise<PrivateDeliveryResult>;
}

export function authorizationId(args: {
  kind: "mcp" | "plugin";
  provider: string;
  sessionId: string;
}): string {
  return `${args.sessionId}:${args.kind}:${args.provider}`;
}

export function captureAuthorization(): OAuthAuthorization & {
  url(): string;
} {
  let request: OAuthAuthorizationRequest | undefined;
  return {
    callback: "gateway",
    deliver: async (next) => {
      request = next;
      return "in_context";
    },
    url: () => {
      if (!request) {
        throw new Error("OAuth flow finished without an authorization request");
      }
      return request.authorizationUrl;
    },
  };
}
